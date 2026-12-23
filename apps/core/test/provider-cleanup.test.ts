import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('provider-cleanup', { tmp: true });
const { fakeCli, sealedAsk } = await import('./fake-cli.ts');
const { callAi } = await import('#lib/server/ai/call.ts');
const { useCliRunner } = await import('#lib/server/ai/run.ts');
const { memory } = await import('@uuli/memory');

test('a completed chat keeps its answer when Windows still holds the provider folder', async (t) => {
  const agent = { cli: 'codex' } as const;
  const db = await memory();
  await db.setSetting('access', { agent, aiReadsText: true, sources: {}, folders: [] });
  const fake = fakeCli(async ({ cwd }) => {
    // A Windows process keeps its working directory locked until it exits.
    const child = spawn(
      process.execPath,
      ['-e', "process.stdout.write('ready');process.stdin.resume()"],
      {
        cwd,
        windowsHide: true,
        stdio: 'pipe'
      }
    );
    const closed = once(child, 'close');
    t.after(async () => {
      child.stdin.end();
      await closed;
    });
    await once(child.stdout, 'data');
    setTimeout(() => child.stdin.end(), 160);
    return { value: { answer: 'Seven seedlings.' } };
  });
  useCliRunner(fake.runner);
  t.after(() => useCliRunner(null));
  const reply = await callAi<{ answer: string }>({
    ...(await sealedAsk('chat', 'Help', 'Count the seedlings')),
    agent,
    permit: { chat: 'garden', scope: 'chat:garden', where: 'A chat' },
    schema: { type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'] },
    ms: 5000
  });
  assert.equal(fake.runs.length, 1);
  assert.ok(reply.ok, JSON.stringify(reply));
  assert.equal(reply.value.answer, 'Seven seedlings.');
  assert.equal((await db.egress({ limit: 1 }))[0].ok, true);
  const { cwd } = fake.runs[0];
  for (let i = 0; i < 100 && existsSync(cwd); i++) await wait(50);
  assert.equal(existsSync(cwd), false);
});
