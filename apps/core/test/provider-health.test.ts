import assert from 'node:assert/strict';
import { test } from 'node:test';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('provider-health', { scan: true, closeMemory: true });
const { memory } = await import('@uuli/memory');
const {
  trackRequest,
  providerHealth,
  sortingPaused,
  providerNotice,
  recovered,
  sortingStalled,
  sortingAlert,
  SORT_STALL_MS
} = await import('#lib/server/ai/health.ts');
const { callAi } = await import('#lib/server/ai/call.ts');
const { openGate } = await import('#lib/server/gate/index.ts');
const { parseClaudeJson } = await import('#lib/server/ai/tools-used.ts');
const { overlayAsk } = await import('#lib/server/overlay.ts');
const { answerQuestion } = await import('#lib/server/ask.ts');
const { useCliRunner } = await import('#lib/server/ai/run.ts');
const { useEmbedder } = await import('@uuli/models');
const { fakeCli } = await import('./fake-cli.ts');

test('a cooldown expires, grows on repeated failures and never blocks other profiles', () => {
  const agent = { cli: 'claude' as const, profileDir: 'fictional-a' };
  const failure = { ok: false as const, why: 'sign-in' };
  trackRequest(agent)(failure, 0);
  assert.ok(sortingPaused(agent, 299999));
  assert.ok(!sortingPaused(agent, 300000));
  assert.ok(!sortingPaused({ ...agent, profileDir: 'fictional-b' }, 1));
  assert.ok(!sortingPaused({ ...agent, cli: 'codex' }, 1));
  trackRequest(agent)(failure, 300000);
  assert.equal(providerHealth(agent)?.retryAt, 900000);
  const slow = trackRequest(agent);
  trackRequest(agent)({ ok: true });
  slow(failure);
  assert.equal(providerHealth(agent), undefined);
  const old = trackRequest(agent);
  trackRequest(agent)(failure);
  old({ ok: true });
  assert.ok(sortingPaused(agent));
  recovered(agent, 'old');
  assert.ok(sortingPaused(agent));
});

test('isolated timeouts allow retry, repeated outages back off and recovery clears the pause', () => {
  const agent = { cli: 'codex' as const, profileDir: 'fictional-b' };
  for (let i = 1; i <= 3; i++) {
    trackRequest(agent)({ ok: false, why: 'timeout' }, 10);
    assert.equal(sortingPaused(agent, 11), i === 3);
  }
  assert.equal(sortingPaused(agent, 60010), false);
  trackRequest(agent)({ ok: true });
  assert.equal(providerHealth(agent), undefined);
});

test('permission failures explain the sorting pause without exposing provider output', async (t) => {
  const agent = { cli: 'codex' as const };
  const access = { agent, aiReadsText: true, sources: {}, folders: [] };
  await (await memory()).setSetting('access', access);
  useEmbedder(async (texts) => texts.map(() => [1, ...Array(383).fill(0)]));
  t.after(() => {
    useCliRunner(null);
    useEmbedder(null);
    trackRequest(agent)({ ok: true });
  });
  const fake = fakeCli(() => ({ code: 1 }));
  useCliRunner(async (run) => ({
    ...(await fake.runner(run)),
    stderr: 'Error: Operation not permitted (os error 1) private detail'
  }));
  for (let count = 1; count <= 3; count++) {
    const panel = await overlayAsk('ask', {}, 'How are the pottery classes?');
    assert.ok('error' in panel);
    if (count < 3) assert.equal(providerNotice(access), undefined);
  }
  const notice = providerNotice(access);
  assert.equal(notice?.issue, 'unavailable');
  assert.equal(notice?.accessFailed, true);
  assert.doesNotMatch(JSON.stringify(notice), /private detail/);
  assert.equal(providerNotice({ ...access, privateMode: true }), undefined);
  trackRequest(agent)({ ok: false, why: 'failed', accessFailed: true });
  assert.equal(providerNotice(access)?.id, notice.id);
  trackRequest(agent)({ ok: false, why: 'timeout' });
  assert.equal(providerNotice(access)?.accessFailed, undefined);
  trackRequest(agent)({ ok: true });
  assert.equal(providerNotice(access), undefined);
});

for (const cli of ['codex', 'claude'] as const) {
  test(
    cli +
      ' reports sign-in and limit errors in chat and panel without replaying or exposing the request',
    async (t) => {
      const mem = await memory();
      const agent = { cli };
      const access = { agent, aiReadsText: true, sources: {}, folders: [] };
      await mem.setSetting('access', access);
      useEmbedder(async (texts) => texts.map(() => [1, ...Array(383).fill(0)]));
      t.after(() => {
        useCliRunner(null);
        useEmbedder(null);
      });
      for (const issue of ['sign-in', 'limit']) {
        const message =
          (issue === 'sign-in' ? 'Your refresh token has expired.' : 'usage_limit_reached') +
          ' private detail';
        const event =
          cli === 'codex'
            ? { type: 'turn.failed', error: { message } }
            : { type: 'result', is_error: true, result: message };
        const fake = fakeCli(() => ({ code: 1, stdout: JSON.stringify(event) }));
        useCliRunner(fake.runner);
        const panel = await overlayAsk('ask', {}, 'How are the pottery classes?');
        assert.ok('error' in panel);
        const chat = await answerQuestion({ question: 'How are the pottery classes?' });
        assert.ok(chat.failed);
        assert.deepEqual(
          chat.signIn,
          issue === 'sign-in' ? { cli, id: providerNotice(access)?.id } : undefined
        );
        assert.equal(fake.runs.length, 2);
        assert.equal(providerNotice(access)?.issue, issue);
        assert.equal(providerNotice({ ...access, privateMode: true }), undefined);
        for (const line of [panel.error, chat.answer]) {
          assert.match(line, new RegExp(cli, 'i'));
          assert.match(line, issue === 'sign-in' ? /sign-in/ : /usage limit/);
          assert.doesNotMatch(line, /private detail/);
        }
        const working = fakeCli(() => ({ value: { text: 'Ready' } }));
        useCliRunner(working.runner);
        assert.deepEqual(await overlayAsk('ask', {}, 'Are you there?'), { text: 'Ready' });
        assert.equal(providerNotice(access), undefined);
      }
    }
  );
}

test('a late response cannot reopen a recovered login or downgrade a known sign-in error', () => {
  const agent = { cli: 'claude' as const, profileDir: 'fictional-c' };
  const failure = { ok: false as const, why: 'sign-in' };
  const early = trackRequest(agent);
  trackRequest(agent)({ ok: true });
  early(failure);
  assert.equal(providerHealth(agent), undefined);
  trackRequest(agent)(failure);
  const id = providerHealth(agent)!.id;
  trackRequest(agent)({ ok: false, why: 'timeout' });
  assert.equal(providerHealth(agent)?.issue, 'sign-in');
  const pending = trackRequest(agent);
  recovered(agent, id);
  pending(failure);
  assert.equal(providerHealth(agent), undefined);
});

test('non-stream Claude parsing recovers arrays and warning-prefixed JSON, and classifies zero-exit stdout auth errors', async (t) => {
  const agent = { cli: 'claude' as const, profileDir: 'fictional-parse' };
  const access = { agent, aiReadsText: true, sources: {}, folders: [] };
  await (await memory()).setSetting('access', access);
  t.after(() => {
    useCliRunner(null);
    trackRequest(agent)({ ok: true });
  });
  const callSort = async (stdout: string) => {
    const base = fakeCli(() => ({ code: 0, stdout }));
    useCliRunner(base.runner);
    const gate = await openGate('sort');
    const sealed = await gate.seal({ system: ['Sort items.'], prompt: ['One line.'] });
    return callAi<{ items: string[] }>({
      ...sealed,
      agent,
      schema: { type: 'object', properties: { items: { type: 'array' } }, required: ['items'] },
      ms: 5000
    });
  };

  // JSON array output ending with a result event.
  const arrayOut = JSON.stringify([
    { type: 'system', subtype: 'init' },
    { type: 'result', structured_output: { items: ['a'] }, duration_api_ms: 40, num_turns: 1 }
  ]);
  assert.equal(parseClaudeJson(arrayOut).format, 'array');
  const fromArray = await callSort(arrayOut);
  assert.ok(fromArray.ok);
  assert.deepEqual(fromArray.value, { items: ['a'] });

  // Non-JSON warning line before the JSON result line.
  const noisyOut =
    'Warning: fixture notice\n' +
    JSON.stringify({ type: 'result', structured_output: { items: ['b'] }, num_turns: 1 }) +
    '\n';
  assert.equal(parseClaudeJson(noisyOut).format, 'lines');
  const fromLines = await callSort(noisyOut);
  assert.ok(fromLines.ok);
  assert.deepEqual(fromLines.value, { items: ['b'] });

  // Zero-exit plain-text auth failure on stdout classifies as sign-in rather than unreadable.
  const authText = await callSort('OAuth token has expired. Please log in again.');
  assert.ok(!authText.ok);
  assert.equal(authText.why, 'sign-in');

  // Empty stdout stays unreadable.
  trackRequest(agent)({ ok: true });
  const empty = await callSort('');
  assert.ok(!empty.ok);
  assert.equal(empty.why, 'unreadable');
});

test('sorting pause escalates to a stall alert after one hour and clears on recovery', () => {
  const agent = { cli: 'claude' as const, profileDir: 'fictional-stall' };
  const access = { agent, sources: {}, folders: [] };
  const watch = { on: true, aiSort: true };
  const start = 10_000_000;
  trackRequest(agent)({ ok: false, why: 'sign-in' }, start);
  const early = providerNotice(access, start + SORT_STALL_MS - 1);
  assert.equal(early?.since, start);
  assert.equal(early?.stalled, false);
  assert.equal(sortingStalled(access, watch, start + SORT_STALL_MS - 1), undefined);

  const stalled = sortingStalled(access, watch, start + SORT_STALL_MS);
  assert.ok(stalled);
  assert.equal(stalled.stalled, true);
  assert.equal(
    sortingStalled(access, { on: true, aiSort: false }, start + SORT_STALL_MS),
    undefined
  );
  assert.equal(
    sortingStalled({ ...access, privateMode: true }, watch, start + SORT_STALL_MS),
    undefined
  );
  const copy = sortingAlert(stalled);
  assert.ok(copy.menu.length <= 60);
  assert.match(copy.menu, /Sign in to Claude/);

  // Repeated failures preserve the original pause timestamp.
  trackRequest(agent)({ ok: false, why: 'sign-in' }, start + SORT_STALL_MS + 60_000);
  assert.equal(providerNotice(access, start + SORT_STALL_MS + 60_000)?.since, start);

  trackRequest(agent)({ ok: true }, start + SORT_STALL_MS + 120_000);
  assert.equal(sortingStalled(access, watch, start + SORT_STALL_MS + 120_000), undefined);
});
