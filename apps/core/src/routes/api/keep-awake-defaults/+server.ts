import { error, json } from '@sveltejs/kit';
import { memory } from '@uuli/memory';
import { z } from 'zod';
import { initialDefaults, type KeepAwakeDefaults } from '#lib/shell/awake.ts';
import { record } from '#lib/server/diagnostics.ts';
import type { RequestHandler } from './$types';

const key = 'keep-awake-defaults';
const defaults = z.strictObject({
  allowDisplaySleep: z.boolean(),
  minBatteryPercent: z.int().min(5).max(95).nullable(),
  extendAmount: z.int().min(1).max(720),
  extendUnit: z.enum(['m', 'h']),
  autoWhileWorking: z.boolean()
});

export async function GET() {
  const saved = defaults.safeParse(await (await memory()).getSetting<KeepAwakeDefaults>(key));
  return json(saved.success ? saved.data : initialDefaults, {
    headers: { 'cache-control': 'no-store' }
  });
}

export const POST: RequestHandler = async ({ request }) => {
  const value = defaults.safeParse(await request.json().catch(() => null));
  if (!value.success) error(400, 'Check your session defaults.');
  try {
    await (await memory()).setSetting(key, value.data);
    record('awake.defaults', { outcome: 'saved' });
    return json(value.data);
  } catch {
    record('awake.defaults', { outcome: 'failed' }, 'error');
    error(500, 'Couldn’t save your session defaults.');
  }
};
