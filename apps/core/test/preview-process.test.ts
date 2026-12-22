import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { useThrowawayHome } from './home.ts';

const root = useThrowawayHome('preview-recovery', { scan: true, closeMemory: false });
const ledger = join(root, 'uuli', 'changes', 'preview-pids');
const { previewProcess, recoverPreviewProcesses, shutdownPreviews } =
  await import('../src/lib/server/live/preview-process.ts');
const { runGrouped } = await import('@uuli/platform');
const onlyMac = { skip: process.platform !== 'darwin' };

test('recovery only stops a matching orphaned group in this worktree', onlyMac, async () => {
  const moduleUrl = new URL('../src/lib/server/live/preview-process.ts', import.meta.url).href;
  const owner = spawn(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
    import { previewProcess } from '${moduleUrl}';
    import { runGrouped } from '@uuli/platform';
    const launch=previewProcess(process.env.HOME,['/bin/bash','-c',"trap '' TERM; echo ready; exec /bin/sleep 60"],()=>{});
    await runGrouped(launch.argv[0],launch.argv.slice(1),{
      cwd:process.env.HOME,env:{},ms:60000,onGroup:launch.onGroup,signal:launch.signal,
      onOutput:()=>console.log('ready')
    }).finally(launch.finish);
  `
    ],
    { stdio: ['ignore', 'pipe', 'inherit'] }
  );
  const exited = once(owner, 'exit');
  let pgid = 0;
  try {
    await Promise.race([
      once(owner.stdout, 'data'),
      exited.then(() => assert.fail('fixture exited early'))
    ]);
    const [name] = readdirSync(ledger);
    const file = join(ledger, name);
    const receipt = readFileSync(file, 'utf8');
    assert.ok(!receipt.includes('sleep') && !receipt.includes(root));
    pgid = JSON.parse(receipt).pgid;
    assert.ok(pgid > 1);
    await recoverPreviewProcesses();
    assert.doesNotThrow(() => process.kill(-pgid, 0));
    owner.kill('SIGKILL');
    await exited;
    for (const key of ['command', 'folder']) {
      writeFileSync(file, JSON.stringify({ ...JSON.parse(receipt), [key]: 'wrong' }));
      await recoverPreviewProcesses();
      assert.doesNotThrow(() => process.kill(-pgid, 0));
    }
    writeFileSync(file, receipt);
    await recoverPreviewProcesses();
    assert.deepEqual(readdirSync(ledger), []);
    assert.throws(() => process.kill(-pgid, 0));
    pgid = 0;
  } finally {
    owner.kill('SIGKILL');
    if (pgid > 1)
      try {
        process.kill(-pgid, 'SIGKILL');
      } catch {}
  }
});

test('shutdown drains the group and cleans up its record', onlyMac, async () => {
  const launch = previewProcess(root, ['/bin/sleep', '60'], () => {});
  const child = runGrouped(launch.argv[0], launch.argv.slice(1), {
    cwd: root,
    env: {},
    ms: 60000,
    onGroup: launch.onGroup,
    signal: launch.signal
  }).finally(launch.finish);
  assert.equal(readdirSync(ledger).length, 1);
  await shutdownPreviews();
  await child;
  assert.deepEqual(readdirSync(ledger), []);
});
