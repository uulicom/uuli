import { createHash } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { z } from 'zod';
import { openGate } from '../gate/index.ts';
import { recorded } from './ledger.ts';
import type { ObThought } from '../import/open-brain.ts';

// These are the only errors allowed through to the UI. Supabase responses can contain secrets.
const badInput = 'Enter your Supabase project URL or reference and a personal access token.';
const denied = 'Check your project and token. It needs Database read-only access to this project.';
const unavailable = 'Uuli could not reach Supabase. Check your connection and try again.';
const unreadable =
  'Uuli could not verify the Open Brain thoughts table. Check your project and try again.';
const changed =
  'Open Brain changed during import. Try again to finish. Matching thoughts will be skipped.';
export class BrainError extends Error {}

export function credentials(input: unknown) {
  const parsed = z
    .object({
      project: z.string().trim().max(2048),
      token: z
        .string()
        .trim()
        .regex(/^sbp_[a-zA-Z0-9_-]{20,512}$/)
    })
    .strict()
    .safeParse(input);
  if (!parsed.success) throw new BrainError(badInput);
  const { project, token } = parsed.data;
  // Never send to a host, port or endpoint supplied by the user.
  const ref =
    /^([a-z0-9]{20})$/.exec(project)?.[1] ??
    /^https:\/\/([a-z0-9]{20})\.supabase\.co\/?$/.exec(project)?.[1] ??
    /^https:\/\/supabase\.com\/dashboard\/project\/([a-z0-9]{20})(?:\/[^?#]*)?$/.exec(project)?.[1];
  if (!ref) throw new BrainError(badInput);
  return { ref, token };
}

type Access = ReturnType<typeof credentials>;

// Both schemas have UUID keys. The optional Enhanced column is checked inside
// Postgres so even standard projects never send a restricted thought to Uuli.
const visible = "lower(coalesce(to_jsonb(t)->>'sensitivity_tier', '')) <> 'restricted'";
const summary = `
  select count(*) filter (where ${visible})::text as total,
    count(*)::text as collected,
    pg_catalog.row_security_active('public.thoughts'::regclass) as filtered,
    encode(sha256(convert_to(coalesce(string_agg(id::text || ':' || xmin::text || ',',
      '' order by id) filter (where ${visible}), ''), 'UTF8')), 'hex') as revision
  from public.thoughts t`;
const selectPage = `
  select id::text as id, xmin::text as revision, content,
    to_char(created_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as created_at,
    to_jsonb(t)->>'sensitivity_tier' as sensitivity_tier
  from public.thoughts t
  where ($1::uuid is null or t.id > $1::uuid) and ${visible}
  order by t.id limit $2::integer`;

const count = z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().nonnegative());
const totals = z.tuple([
  z.object({
    total: count,
    collected: count,
    filtered: z.literal(false),
    revision: z.string().regex(/^[a-f0-9]{64}$/)
  })
]);
const batch = z.array(
  z.object({
    id: z.guid(),
    revision: z.string().regex(/^\d+$/),
    content: z.string(),
    created_at: z.iso.datetime({ offset: true }),
    sensitivity_tier: z.string().nullable()
  })
);

class Retry extends Error {
  delay = 0;
}
class SmallerPage extends Error {}

// A byte budget applies to one reply, never the entire collection.
async function read(response: Response): Promise<unknown> {
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    if ([401, 403, 404].includes(response.status)) throw new BrainError(denied);
    if (response.status === 413) throw new SmallerPage();
    if (response.status === 429 || response.status >= 500) {
      const retry = new Retry();
      retry.delay =
        Math.min(
          65,
          Number(response.headers.get('retry-after')) || (response.status === 429 ? 60 : 0)
        ) * 1000;
      throw retry;
    }
    throw new BrainError(unreadable);
  }
  if (!response.body) throw new BrainError(unreadable);
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let size = 0,
    raw = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 16 * 1024 * 1024) throw new SmallerPage();
      raw += decoder.decode(value, { stream: true });
    }
    return JSON.parse(raw + decoder.decode());
  } finally {
    await reader.cancel().catch(() => {});
  }
}

async function query(access: Access, signal: AbortSignal, sql: string, parameters: unknown[] = []) {
  const body = JSON.stringify({ query: sql, parameters });
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    try {
      const call = await recorded(
        {
          gate: await openGate('open-brain'),
          to: 'open-brain',
          profile: null,
          model: null,
          tools: false,
          bytes: Buffer.byteLength(body),
          pieces: 0
        },
        async () => {
          const response = await fetch(
            'https://api.supabase.com/v1/projects/' + access.ref + '/database/query/read-only',
            {
              method: 'POST',
              redirect: 'error',
              credentials: 'omit',
              cache: 'no-store',
              headers: {
                'content-type': 'application/json',
                authorization: 'Bearer ' + access.token
              },
              body,
              signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)])
            }
          );
          return { ok: true, tokens: null, result: await read(response) };
        }
      );
      if (!call.ledgerId) throw new BrainError('Uuli could not record this request. Try again.');
      return call.out.result;
    } catch (e) {
      signal.throwIfAborted();
      if (e instanceof BrainError || e instanceof SmallerPage) throw e;
      if (e instanceof SyntaxError) throw new BrainError(unreadable);
      if (attempt >= 2) throw new BrainError(unavailable);
      await wait(Math.max(500 * 2 ** attempt, e instanceof Retry ? e.delay : 0), undefined, {
        signal
      });
    }
  }
}

async function inventory(access: Access, signal: AbortSignal) {
  const parsed = totals.safeParse(await query(access, signal, summary));
  if (!parsed.success || parsed.data[0].total > parsed.data[0].collected)
    throw new BrainError(unreadable);
  return parsed.data[0];
}

// Compare the ordered IDs and Postgres row versions before, during and after
// the walk. A missing or substituted page cannot look like a complete import.
export async function readThoughts(
  access: Access,
  signal: AbortSignal,
  start: (total: number, restricted: number) => void,
  save: (rows: ObThought[]) => Promise<void>
) {
  const before = await inventory(access, signal);
  start(before.total, before.collected - before.total);
  const digest = createHash('sha256');
  let cursor: string | null = null,
    found = 0,
    limit = 256;
  while (found < before.total) {
    signal.throwIfAborted();
    let result: unknown;
    try {
      result = await query(access, signal, selectPage, [cursor, limit]);
    } catch (e) {
      if (!(e instanceof SmallerPage)) throw e;
      if (limit === 1)
        throw new BrainError('One thought was too large to read. The import is incomplete.');
      limit = Math.floor(limit / 2);
      continue;
    }
    const parsed = batch.safeParse(result);
    if (!parsed.success || parsed.data.length > limit) throw new BrainError(unreadable);
    if (!parsed.data.length || found + parsed.data.length > before.total)
      throw new BrainError(changed);
    for (const row of parsed.data) {
      if (
        (cursor !== null && row.id <= cursor) ||
        row.sensitivity_tier?.toLowerCase() === 'restricted' ||
        row.content.includes(access.token)
      )
        throw new BrainError(unreadable);
      cursor = row.id;
      digest.update(row.id + ':' + row.revision + ',');
    }
    found += parsed.data.length;
    signal.throwIfAborted();
    await save(parsed.data);
  }
  if (digest.digest('hex') !== before.revision) throw new BrainError(changed);
  const after = await inventory(access, signal);
  if (
    before.total !== after.total ||
    before.collected !== after.collected ||
    before.revision !== after.revision
  )
    throw new BrainError(changed);
}
