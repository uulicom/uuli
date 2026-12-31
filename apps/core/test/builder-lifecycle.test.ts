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

test('the snapshot reports a file removed just after stat as changed', async (t) => {
  const fs = (await import('node:fs')).default;
  const { syncBuiltinESMExports } = await import('node:module');
  const folder = join(home, 'race');
  const file = join(folder, 'changed');
  mkdirSync(folder);
  writeFileSync(file, 'same');
  const snap = await takeSnapshot(folder);
  assert.ok(snap);
  fs.utimesSync(file, new Date(0), new Date(0));
  const open = fs.createReadStream;
  let removed = false;
  const hook = t.mock.method(fs, 'createReadStream', (...args: Parameters<typeof open>) => {
    if (args[0] === file && !removed) {
      removed = true;
      fs.unlinkSync(file);
    }
    return open(...args);
  });
  syncBuiltinESMExports();
  try {
    assert.deepEqual(await changedSince(snap.id), ['changed']);
    assert.ok(removed);
  } finally {
    hook.mock.restore();
    syncBuiltinESMExports();
  }
});

test('Claude replay keeps distinct text blocks, including partial messages after a complete message', () => {
  const stream = new DriverSummary();
  const delta = (text: string, index = 0) => ({
    type: 'stream_event',
    event: { type: 'content_block_delta', index, delta: { type: 'text_delta', text } }
  });
  const raw = [
    delta('Fir'),
    delta('st'),
    {
      type: 'assistant',
      message: {
        content: [
          { type: 'text', text: 'First' },
          { type: 'tool_use', name: 'Read', id: 'r' }
        ]
      }
    },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'r' }] } },
    { type: 'stream_event', event: { type: 'message_start' } },
    delta('Next'),
    delta('Fi', 1),
    delta('nal', 1),
    { type: 'result', result: 'Final', usage: { input_tokens: 45, output_tokens: 10 } }
  ];
  for (const event of raw) stream.add(event);
  const saved = jsonEvents(stream.stdout());
  assert.deepEqual(turnSteps(saved), turnSteps(raw));
  assert.equal(turnText(turnSteps(saved)), 'First\n\nNext\n\nFinal');
  assert.equal(claudeToolsUsed(stream.stdout())?.[0].done, 1);
});

test('the replay budget includes final answers and excludes unrelated result payloads', () => {
  const stream = new DriverSummary();
  const huge = 'x'.repeat(9 * 1024 * 1024);
  stream.add({
    type: 'result',
    result: 'ok',
    structured_output: { answer: 'yes' },
    permission_denials: [{ input: huge }],
    usage: { output_tokens: 5, extra: huge },
    duration_api_ms: 40,
    num_turns: 2
  });
  assert.ok(stream.stdout().length < 512);
  assert.deepEqual(jsonEvents(stream.stdout())[0], {
    type: 'result',
    result: 'ok',
    structured_output: { answer: 'yes' },
    usage: { output_tokens: 5 },
    duration_api_ms: 40,
    num_turns: 2
  });
  stream.add({ type: 'result', result: huge });
  assert.throws(() => stream.stdout(), /budget/);
});

test('a low five-hour Codex window defers sorting even with weekly capacity', async () => {
  const { observePlan, foregroundCall, backgroundPaused, planUsage, clearPlan } =
    await import('../src/lib/server/ai/plan-usage.ts');
  const profile = { cli: 'codex' as const, profileDir: 'fictional-short' };
  const observe = observePlan(profile);
  const done = foregroundCall(profile);
  try {
    observe.codex(
      { rateLimits: { primary: { windowDurationMins: 300, usedPercent: 95, resetsAt: 10 } } },
      100
    );
    assert.ok(backgroundPaused(profile, 110));
    observe.codex(
      { rateLimits: { secondary: { windowDurationMins: 10080, usedPercent: 24 } } },
      120
    );
    assert.ok(backgroundPaused(profile, 130));
    assert.equal(planUsage(profile, 130)?.week?.left, 76);
    assert.equal(planUsage(profile, 130)?.fiveHours, undefined);
    assert.equal(backgroundPaused(profile, 10000), false);
    assert.equal(planUsage(profile, 10000)?.week?.left, 76);
  } finally {
    done();
    clearPlan(profile);
  }
});

test('Claude retry replay retains bounded diagnostics and drops free text', () => {
  const summary = new DriverSummary();
  const retry = { type: 'system', subtype: 'api_retry' };
  summary.add({ ...retry, error: 'private', error_status: 600, message: 'private' });
  summary.add({ ...retry, error: 'authentication_failed', error_status: 401 });
  summary.add({ ...retry, error: 'unknown', error_status: null });
  assert.deepEqual(jsonEvents(summary.stdout()), [
    retry,
    { ...retry, error: 'authentication_failed', error_status: 401 },
    { ...retry, error: 'unknown', error_status: null }
  ]);
});
