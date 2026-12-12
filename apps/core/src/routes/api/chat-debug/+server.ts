import { error, json } from '@sveltejs/kit';
import {
  chatDebugAvailable,
  chatDebugOn,
  clearTraces,
  setChatDebug
} from '#lib/server/chat/debug.ts';

/**
 * "Show what each chat turn saw (debug)": off unless turned on. On, each chat answer keeps a trace
 * on this Mac (docs/decisions/2026-12-09_a-chat-turn-shows-what-it-saw.md). Development only: the
 * built app answers `available: false` and refuses to turn it on.
 */
export async function GET() {
  return json({ on: await chatDebugOn(), available: chatDebugAvailable() });
}

/** { on }: turn it on or off. Turning it off keeps the traces until they are cleared. */
export async function POST({ request }) {
  const body = (await request.json()) as { on?: unknown };
  if (typeof body.on !== 'boolean') error(400, 'on: not true or false');
  if (body.on && !chatDebugAvailable()) error(404, 'not in the built app');
  await setChatDebug(body.on);
  return json({ on: body.on });
}

/** Clear debug traces: every trace goes. */
export async function DELETE() {
  await clearTraces();
  return json({ ok: true });
}
