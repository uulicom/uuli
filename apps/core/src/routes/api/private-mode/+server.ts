import { revokeWorkerPermissions } from '#lib/server/live/worker-grants.ts';
import { pausePhones } from '#lib/server/remote/lifetime.ts';
import { cancelPriceCheck } from '#lib/server/ai/price-updates.ts';
import { pauseTelemetry, reloadTelemetry } from '#lib/server/telemetry.ts';
import { json } from '@sveltejs/kit';
import { memory } from '@uuli/memory';
import type { AccessChoice } from '@uuli/contract';

import { clearPreviews } from '#lib/server/ai/chat-driver.ts';
import { stopSharing } from '#lib/server/mcp-grants.ts';
export async function POST({ request }: { request: Request }) {
  const body = await request.json().catch(() => null);
  const mem = await memory();
  if (body?.enterPrivate === true && body?.leavePrivate === undefined) {
    revokeWorkerPermissions();
    pauseTelemetry();
    await pausePhones();
    await mem.mergeSetting('access', {
      privateMode: true,
      agent: null,
      aiReadsText: false,
      aiSaves: false,
      agentTools: false,
      agentOwnSetup: false,
      liveReads: false,
      liveWrites: false,
      liveInstalls: false,
      liveCalendar: false,
      pillMaskText: true,
      pillWarmText: false,
      pillSees: false
    });
    cancelPriceCheck();
    await (await import('#lib/server/coordination.ts')).invalidateAllCoordination();
    await clearPreviews();
    stopSharing();
    return json({ ok: true });
  }
  if (
    body?.leavePrivate !== true ||
    (await mem.getSetting<AccessChoice>('access'))?.privateMode !== true
  )
    return json({ ok: false }, { status: 400 });
  // Keep sign-ins, but never silently restart an external connection.
  await mem.db.query(
    `update settings set value=value || '{"level":"pending"}'::jsonb where key like 'mcp-grant:%'`
  );
  await mem.mergeSetting('access', {
    privateMode: false,
    aiReadsText: false,
    aiSaves: false,
    agentTools: false,
    agent: null
  });
  await reloadTelemetry(true);
  return json({ ok: true });
}
