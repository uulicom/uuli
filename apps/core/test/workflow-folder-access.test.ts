import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { mkdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import type { Launch } from '#lib/chats/development.ts';
import { useThrowawayHome } from './home.ts';
useThrowawayHome('workflow-folder-access', { scan: true, closeMemory: true });
const mac = await import('#lib/server/live/mac-command.ts');
mock.module('#lib/server/live/mac-command.ts', {
  exports: { ...mac, macCommandsAvailable: () => true }
});
const { available } = await import('@uuli/platform');
const { team, parentTurn, access, mem, plan, provider } = await import('./worker-fixture.ts');
const { orchestration } = await import('#lib/server/workflows/tools.ts');
const { workerPermissionsCurrent, workerPreviewsAllowed } =
  await import('#lib/server/live/worker-grants.ts');
await mem.setSetting('access', { ...access, liveWrites: true });
await mem.setSetting('maxConcurrentWorkers', 0);
test(
  'saving a launch keeps parent controls and active grants, but changing access with the launch revokes both',
  { skip: !available('team-git') },
  async (t) => {
    const { createFolder } = await import('#lib/server/chat-folders.ts');
    const { saveDefaults, folderDefaults } = await import('#lib/server/folder-defaults.ts');
    const { activateWorkerPermissions, activeWorkerGrant } =
      await import('#lib/server/live/worker-grants.ts');
    const { folderSettings } = await import('#lib/server/live/folder-settings.ts');
    const { answerPermit, watchPermits } = await import('#lib/server/ai/permits.ts');
    const root = join(realpathSync(process.env.UULI_SCAN_HOME!), 'Preview');
    mkdirSync(join(root, '.git'), { recursive: true });
    const folder = await createFolder('Preview');
    assert.ok(folder);
    await saveDefaults(
      folder.id,
      {
        choice: { profile: provider.profileId, mode: 'auto' },
        project: '~/Preview',
        isolated: true,
        connectors: true
      },
      undefined,
      { connections: [] }
    );
    const a = await team(
      t,
      ['completed', 'running'],
      undefined,
      { ...plan, posture: 'auto_worktree', project: { path: root, baseBranch: 'main' } },
      folder.id
    );
    const turn = await parentTurn(t, a.parent);
    const grant = a.run.stages[0].permissions!;
    const session = {
      id: 'test-service',
      chat: a.rows[1].child_chat_id!,
      folder: '/checkout',
      shown: '/checkout',
      checks: [],
      commitsFine: null,
      started: '',
      ends: '',
      worktree: {
        folder: '/checkout',
        source: root,
        branch: 'uuli/test-service',
        common: join(root, '.git')
      }
    };
    const release = activateWorkerPermissions(session, grant, turn.signal, 'auto');
    assert.ok(release);
    t.after(release);
    const initial = activeWorkerGrant(session)!;
    const check = () => orchestration(turn, 'check_workers', { runId: a.id });
    assert.ok(!(await check()).refused);
    const launch: Launch = {
      name: 'Store',
      install: '',
      browser: 'Default',
      services: [{ name: 'Web', command: 'npm run dev', port: 4100, credentials: [], files: [] }]
    };
    const off = watchPermits((cards) => {
      const card = cards.find((item) => item.chat === a.parent && item.local?.folderSettings);
      if (card) queueMicrotask(() => answerPermit(card.id, card.code, true));
    });
    t.after(off);
    const response = await folderSettings(
      turn,
      { action: 'propose', configurations: [launch] },
      turn.signal
    );
    assert.equal(response.actionOutcome, 'changed', JSON.stringify(response));
    const saved = await folderDefaults(folder.id);
    assert.ok(saved.development);
    assert.equal(workerPreviewsAllowed(session), false);
    await saveDefaults(folder.id, saved);
    assert.equal(initial.signal.aborted, false);
    assert.equal(activeWorkerGrant(session), initial);
    assert.equal(workerPermissionsCurrent(grant, a.parent), true);
    assert.ok(!(await check()).refused);
    await saveDefaults(folder.id, {
      ...saved,
      connectors: false,
      development: { launches: [{ ...launch, browser: 'Firefox' }] }
    });
    assert.equal(initial.signal.aborted, true);
    assert.equal(workerPermissionsCurrent(grant, a.parent), false);
    assert.ok((await check()).refused);
  }
);
