import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { useThrowawayHome } from './home.ts';
import { DriverSummary } from '../src/lib/server/ai/driver-summary.ts';
import { jsonEvents, codexToolsUsed, claudeToolsUsed } from '../src/lib/server/ai/tools-used.ts';
import { turnSteps, turnText } from '../src/lib/server/ai/turn-text.ts';
const home = useThrowawayHome('snapshot-test', { scan: true });
const { takeSnapshot, changedSince, filesOf } = await import('../src/lib/server/live/snapshot.ts');
test('command snapshots yield to timers and skip dependency and build directories', async (t) => {
  const folder = join(home, 'work');
  for (const dir of ['node_modules', 'dist', 'target', '.svelte-kit', '.wrangler', '.turbo']) {
    mkdirSync(join(folder, dir), { recursive: true });
    writeFileSync(join(folder, dir, 'hidden'), 'unchanged');
  }
  for (let i = 0; i < 512; i++) writeFileSync(join(folder, String(i)), 'before');
  assert.equal((await filesOf(folder))?.length, 512);
  let last = performance.now(),
    worst = 0,
    ticks = 0;
  const timer = setInterval(() => {
    const now = performance.now();
    ticks++;
    worst = Math.max(worst, now - last);
    last = now;
  }, 2);
  try {
    const snap = await takeSnapshot(folder);
    assert.ok(snap);
    assert.ok(ticks > 0);
    ticks = 0;
    writeFileSync(join(folder, '25'), 'after');
    writeFileSync(join(folder, 'node_modules', 'ignored'), 'added');
    assert.deepEqual(await changedSince(snap.id), ['25']);
    assert.ok(ticks > 0);
    t.diagnostic('Maximum timer gap, ms: ' + worst.toFixed(2));
    if (process.env.UULI_MEASURE_SNAPSHOT) assert.ok(worst < 20);
  } finally {
    clearInterval(timer);
  }
});
test('long driver streams replay answers and exact tool counts without retaining tool payloads', () => {
  const stream = new DriverSummary(),
    output = 'secret'.repeat(8000);
  stream.add({ type: 'thread.started' });
  for (let n = 0; n < 5000; n++) {
    stream.add({ type: 'item.updated', item: { text: output } });
    stream.add({
      type: 'item.completed',
      item: {
        id: String(n),
        type: 'command_execution',
        status: 'completed',
        aggregated_output: output
      }
    });
  }
  stream.add({ type: 'item.completed', item: { type: 'agent_message', text: 'Done' } });
  stream.add({ type: 'turn.completed', usage: { input_tokens: 128 } });
  const text = stream.stdout();
  assert.ok(text.length < 1000000);
  assert.ok(!text.includes('secret'));
  assert.equal(codexToolsUsed(text)?.[0].n, 5000);
  assert.deepEqual(jsonEvents(text).at(-1)?.usage, { input_tokens: 128 });
  assert.equal(turnText(turnSteps(jsonEvents(text))), 'Done');
  const claude = new DriverSummary();
  claude.add({
    type: 'assistant',
    message: { content: [{ type: 'tool_use', name: 'Read', id: 'one', input: output }] }
  });
  claude.add({
    type: 'user',
    message: { content: [{ type: 'tool_result', tool_use_id: 'one', content: output }] }
  });
  claude.add({ type: 'assistant', message: { content: [{ type: 'text', text: 'OK' }] } });
  claude.add({ type: 'result', result: 'OK' });
  assert.ok(!claude.stdout().includes('secret'));
  assert.equal(claudeToolsUsed(claude.stdout())?.[0].n, 1);
  assert.equal(turnText(turnSteps(jsonEvents(claude.stdout()))), 'OK');
});

test('only a busy profile with low fresh capacity defers background AI', async () => {
  const { observePlan, foregroundCall, backgroundPaused } =
    await import('../src/lib/server/ai/plan-usage.ts');
  const profile = { cli: 'codex' as const, profileDir: 'fictional' };
  observePlan(profile).codex(
    { rateLimits: { primary: { windowDurationMins: 10080, usedPercent: 92 } } },
    100
  );
  assert.equal(backgroundPaused(profile, 101), false);
  const done = foregroundCall(profile),
    other = foregroundCall(profile);
  assert.ok(backgroundPaused(profile, 101));
  assert.equal(backgroundPaused({ ...profile, profileDir: 'other' }, 101), false);
  done();
  assert.ok(backgroundPaused(profile, 101));
  assert.equal(backgroundPaused(profile, 1000000), false);
  other();
  assert.equal(backgroundPaused(profile, 101), false);
});
test('a dozen updates stay attached to the user turn that prompted each one', async () => {
  const { AnswerProgress } = await import('../src/lib/server/chat-progress.ts');
  const p = new AnswerProgress('Review', []);
  p.asking('codex', false);
  const anchors: string[] = [];
  p.postAfter('0', async (post) => {
    anchors.push(post.after);
  });
  for (let n = 0; n < 4; n++) {
    if (n) {
      p.beginFollowUp();
      p.finishFollowUp(String(n), 'sent');
    }
    for (let i = 0; i < 3; i++) p.update('Milestone ' + (n * 3 + i));
  }
  await p.finishPosts(p.finish());
  assert.deepEqual(anchors, ['0', '0', '0', '1', '1', '1', '2', '2', '2', '3', '3', '3']);
});
