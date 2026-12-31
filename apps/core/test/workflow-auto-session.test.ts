import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { useThrowawayHome } from './home.ts';
useThrowawayHome('auto-team-session', { scan: true, closeMemory: true, tmp: true });
const mac = await import('#lib/server/live/mac-command.ts');
mock.module('#lib/server/live/mac-command.ts', {
  exports: { ...mac, macCommandsAvailable: () => true }
});
const { mem, access, provider, parentTurn } = await import('./worker-fixture.ts');
const { createFolder } = await import('#lib/server/chat-folders.ts');
const { createChat } = await import('#lib/server/chats.ts');
const { saveDefaults } = await import('#lib/server/folder-defaults.ts');
const { beginWork } = await import('#lib/server/live/worktree.ts');
const { setPreset, stopSession } = await import('#lib/server/live/session.ts');
const { orchestration } = await import('#lib/server/workflows/tools.ts');
const { permitAsks } = await import('#lib/server/ai/permits.ts');
const { chatChoiceKey } = await import('#lib/server/chat-models.ts');

test(
  'an isolated Auto team inherits one login across callbacks and stops with the parent session',
  { skip: process.platform !== 'darwin' },
  async (t) => {
    await mem.setSetting('access', { ...access, liveWrites: true });
    await mem.setSetting('maxConcurrentWorkers', 0);
    const root = join(realpathSync(process.env.UULI_SCAN_HOME!), 'Orchard');
    execFileSync('git', ['init', '-q', '-b', 'main', root]);
    execFileSync('git', [
      '-C',
      root,
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.invalid',
      'commit',
      '--allow-empty',
      '-m',
      'Seed'
    ]);
    const folder = (await createFolder('Orchard'))!.id;
    const choice = { profile: provider.profileId, mode: 'auto' as const };
    await saveDefaults(folder, { project: '~/Orchard', isolated: true, choice }, undefined, {
      connections: []
    });
    const parent = (await createChat({ folder })).id;
    await mem.setSetting(chatChoiceKey(parent), choice);
    const session = await beginWork(parent, root, 'head', undefined, false);
    if (!session.ok) assert.fail(session.message);
    assert.ok(setPreset(parent, session.session.id, choice.profile, 'auto'));
    const turn = await parentTurn(t, parent);
    turn.mode = 'auto';
    turn.write = { chat: parent, session: session.session } as NonNullable<typeof turn.write>;
    const request = {
      who: { name: 'Botanist', role: 'Check orchard trees' },
      task: 'Inspect trees.',
      mode: 'auto'
    };
    const start = await orchestration(turn, 'spawn_worker', request);
    const read = (result: typeof start) => JSON.parse(result.lines[0]?.passage?.passage ?? '{}');
    assert.equal(read(start).status, 'queued', JSON.stringify(start));
    const { runId } = read(start);
    const callback = await parentTurn(t, parent);
    callback.mode = 'auto';
    callback.teamRun = runId;
    callback.coordinating = true;
    const next = await orchestration(callback, 'spawn_worker', {
      ...request,
      task: 'Examine leaves.',
      runId
    });
    assert.equal(read(next).status, 'queued', JSON.stringify(next));
    assert.ok(!permitAsks().some((p) => p.chat === parent));
    stopSession(parent);
    assert.ok((await orchestration(callback, 'check_workers', { runId })).refused);
  }
);
