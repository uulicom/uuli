import { available } from '@uuli/platform';
import { error, json } from '@sveltejs/kit';
import type { AccessChoice } from '@uuli/contract';
import { memory } from '@uuli/memory';
import { installedTools, installsOn, installView, uninstall } from '#lib/server/live/installs.ts';

/**
 * "Let Uuli install tools when you say yes" and the tools Uuli installed, for Settings
 * (docs/decisions/2026-12-07_uuli-installs-tools-with-a-yes.md).
 */
export async function GET() {
  const access = await (await memory()).getSetting<AccessChoice>('access');
  return json({
    on: available('live-commands') && installsOn(access),
    writes: access?.liveWrites === true,
    tools: installedTools().map(installView)
  });
}

/** { on }: the switch. { uninstall: id }: the manager's own uninstall of one tool Uuli installed. */
export async function POST({ request }) {
  if (!available('live-commands')) error(403, 'Tool installation is unavailable on this computer.');
  const body = (await request.json()) as { on?: unknown; uninstall?: unknown };
  if (typeof body.on === 'boolean') {
    await (await memory()).mergeSetting('access', { liveInstalls: body.on });
    return json({ ok: true });
  }
  if (typeof body.uninstall === 'string') {
    const r = await uninstall(body.uninstall);
    return json(r.ok ? { ok: true } : { ok: false, message: r.message });
  }
  error(400, 'on or uninstall');
}
