import { error, json } from '@sveltejs/kit';
import { z } from 'zod';
import { memory } from '@uuli/memory';
import { withIdleChat } from '#lib/server/chats.ts';
import { discover } from '#lib/server/hosts/ssh-discovery.ts';
import {
  allowed,
  connectHost,
  disconnectHost,
  hostStatus,
  probe,
  projectBinding,
  safeFolder,
  selectionKey
} from '#lib/server/hosts/ssh-transport.ts';
import type { SSHHost } from '#lib/server/hosts/types.ts';
import { sessionOf } from '#lib/server/live/session.ts';
import { startingWork } from '#lib/server/live/worktree.ts';
import { binding, switching, terminalActive } from '#lib/server/hosts/selection.ts';
import { previewActive } from '#lib/server/live/dev-server.ts';
async function idle(chat: string, change: () => Promise<void>) {
  await withIdleChat(chat, async () => {
    if (
      terminalActive(chat) ||
      sessionOf(chat) ||
      startingWork(chat) ||
      previewActive(chat) ||
      switching.has(chat)
    )
      error(423);
    switching.add(chat);
    try {
      const m = await memory();
      if (
        (
          await m.db.query(
            "select 1 from workflow_runs where parent_chat_id=$1 and status not in ('completed','failed','cancelled','stopped')",
            [chat]
          )
        ).rows.length
      )
        error(423);
      await change();
    } finally {
      switching.delete(chat);
    }
  });
}
// One short-lived review per chat. A changed alias, user, folder or checkout
// requires the user to review again, even if it resolves to the same host key.
const reviews = new Map<string, { host: SSHHost; until: number }>();
const headers = { 'cache-control': 'no-store' };
const preferences = 'project-hosts:discovery';
const sources = z.strictObject({ ssh: z.boolean(), tailscale: z.boolean() });
const chatId = z.string().regex(/^[a-z0-9_-]{1,128}$/i);
async function prefs() {
  const saved = sources.safeParse(await (await memory()).getSetting(preferences));
  return saved.success ? saved.data : { ssh: false, tailscale: false };
}
async function destinations() {
  if (!(await allowed())) return [];
  const { ssh, tailscale } = await prefs();
  return discover(ssh, tailscale);
}
export async function GET({ url }) {
  const chat = url.searchParams.get('chat');
  if (chat && !chatId.safeParse(chat).success) error(400);
  const current = chat ? await (await memory()).getSetting<SSHHost>(selectionKey(chat)) : null;
  const permitted = await allowed();
  const host = current
    ? {
        kind: current.kind,
        alias: current.alias,
        folder: current.folder,
        fingerprint: current.fingerprint
      }
    : null;
  const aliases = url.searchParams.has('status') ? [] : (await destinations()).map((d) => d.alias);
  return json(
    {
      host,
      aliases,
      permitted,
      ...(await prefs()),
      status: chat && current && permitted ? hostStatus(chat) : 'Offline'
    },
    { headers }
  );
}
const target = z.strictObject({
  action: z.enum(['probe', 'connect']),
  chat: chatId,
  alias: z.string().max(200),
  folder: z.string().refine(safeFolder),
  fingerprint: z.string().max(100).optional()
});
const schema = z.union([
  target,
  z.strictObject({ action: z.literal('local'), chat: chatId }),
  sources.extend({ action: z.literal('sources') })
]);
export async function POST({ request }) {
  if (request.headers.get('content-type')?.split(';')[0] !== 'application/json') error(415);
  const body = schema.safeParse(await request.json().catch(() => null));
  if (!body.success) error(400);
  const b = body.data;
  const m = await memory();
  if (b.action === 'sources') {
    if (!(await allowed()) && (b.ssh || b.tailscale)) error(403);
    await m.setSetting(preferences, { ssh: b.ssh, tailscale: b.tailscale });
    return json({}, { headers });
  }
  if (b.action === 'local') {
    reviews.delete(b.chat);
    await idle(b.chat, () => disconnectHost(b.chat));
    return json({}, { headers });
  }
  const d = (await destinations()).find((d) => d.alias === b.alias);
  if (!d) error(403);
  let result = {};
  await idle(b.chat, async () => {
    const project = await projectBinding(b.chat);
    if (!project) error(403);
    const previous = reviews.get(b.chat);
    reviews.delete(b.chat);
    if (
      b.action === 'connect' &&
      (!previous ||
        previous.until < Date.now() ||
        previous.host.fingerprint !== b.fingerprint ||
        binding(previous.host) !==
          binding({ ...previous.host, ...d, user: d.user, folder: b.folder, project }))
    )
      error(409);
    try {
      const { fingerprint, key } = await probe(d);
      const host: SSHHost = { kind: 'ssh', ...d, key, fingerprint, folder: b.folder, project };
      if (b.action === 'probe') {
        for (const [id, review] of reviews) if (review.until < Date.now()) reviews.delete(id);
        reviews.set(b.chat, { host, until: Date.now() + 5 * 60_000 });
        result = { fingerprint, hostname: d.hostname, port: d.port, user: d.user };
        return;
      }
      if (fingerprint !== b.fingerprint) error(409);
      await connectHost(b.chat, host);
    } catch (e) {
      if (e instanceof Error && e.message === 'Host key changed. Connection blocked.') error(412);
      error(409);
    }
  });
  return json(result, { headers });
}
