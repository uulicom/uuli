import { error, json } from '@sveltejs/kit';
import { z } from 'zod';
import { connect, prepare, ConnectionFailure } from '#lib/server/ai/acp/connect.ts';
import {
  detectAcp,
  disconnect,
  enabled,
  programChanged,
  registrations,
  spec
} from '#lib/server/ai/acp/registry.ts';
import { presetTier } from '#lib/server/ai/acp/presets.ts';

const action = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('prepare'), input: z.union([spec, z.uuid()]) }),
  z.strictObject({ action: z.literal('connect'), token: z.uuid(), confirmed: z.literal(true) }),
  z.strictObject({ action: z.literal('remove'), id: z.uuid() })
]);
const reply = (value: unknown) => json(value, { headers: { 'cache-control': 'no-store' } });

export async function GET() {
  if (!enabled()) return reply(null);
  const connected = (await registrations()).map((entry) => ({
    id: entry.id,
    name: entry.name,
    badge: entry.badge,
    connection: entry.connection,
    preset: entry.preset,
    tier: presetTier(entry.preset),
    needsReview: programChanged(entry)
  }));
  const presets = (await detectAcp())
    .filter((p) => p.binary)
    .map((p) => ({ ...p, tier: presetTier(p.preset) }));
  return reply({ connected, presets, windows: process.platform === 'win32' });
}

// The window lock runs first. Prompts and repository settings never reach this route.
export async function POST({ request }: { request: Request }) {
  const url = new URL(request.url);
  if (
    !enabled() ||
    url.protocol !== 'http:' ||
    !['localhost', '127.0.0.1'].includes(url.hostname) ||
    request.headers.get('origin') !== url.origin ||
    request.headers.get('x-uuli-settings') !== 'acp' ||
    request.headers.get('content-type') !== 'application/json'
  )
    error(403);
  const parsed = action.safeParse(await request.json().catch(() => null));
  if (!parsed.success) error(400, 'Check the name, full path, arguments and badge.');
  const data = parsed.data;
  try {
    if (data.action === 'prepare') return reply(await prepare(data.input));
    if (data.action === 'remove') {
      await disconnect(data.id);
      return reply({ ok: true });
    }
    const report = await connect(data.token, request.signal);
    return reply({ ok: true, report });
  } catch (cause) {
    if (data.action === 'connect' && cause instanceof ConnectionFailure)
      return reply({
        ok: false,
        issue: cause.issue,
        ...(cause.report ? { report: cause.report } : {})
      });
    error(
      409,
      data.action === 'prepare'
        ? 'Check the path to the program. If it changed, remove the connection and add it again.'
        : 'Check your sign-in and make sure the program supports ACP.'
    );
  }
}
