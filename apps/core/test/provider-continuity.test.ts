import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { useThrowawayHome } from './home.ts';
const root = useThrowawayHome('provider-continuity', { scan: true, closeMemory: true });
const { beginThread, retireThread } = await import('../src/lib/server/ai/continuity.ts');
const agent = { cli: 'claude' as const };
const turns = [
  { role: 'you' as const, text: 'hello' },
  { role: 'uuli' as const, text: 'hi', provider: agent.cli }
];
const prompt =
  'Today\n\nThe conversation so far:\nThey said: hello\nUuli via Claude said, not a source: hi\n\nQuestion: again';
test('a provider without resume support never holds a chat between turns', () => {
  const lease = beginThread(
    'no-resume',
    new AbortController().signal,
    mkdtempSync(join(root, 'test-')),
    () => assert.fail('reused a CLI-only thread'),
    {
      agent: { cli: 'ollama' },
      context: 'same',
      turns: [],
      question: 'hello',
      prompt: 'Today\n\nQuestion: hello'
    }
  );
  assert.equal(lease.claim(process.execPath, 1), undefined);
  assert.equal(lease.possible, false);
  retireThread('no-resume');
});

test('only a newly sealed, unchanged clean exchange may continue', () => {
  for (const variant of [
    'reuse',
    'revoke',
    'edit',
    'mask',
    'catalog',
    'context',
    'background',
    'tool',
    'delete',
    'failed',
    'overlap'
  ]) {
    const share = new AbortController();
    const reasons: string[] = [];
    let closed = 0,
      reused = 0;
    const begin = (first: boolean) =>
      beginThread(
        'sample',
        share.signal,
        mkdtempSync(join(root, 'test-')),
        () => {
          reused++;
        },
        {
          agent,
          state: (phase) => reasons.push(phase),
          context: !first && variant === 'context' ? 'different' : 'same',
          turns: first
            ? []
            : variant === 'edit'
              ? [turns[0], { ...turns[1], text: 'edited' }]
              : turns,
          question: first ? 'hello' : 'again',
          prompt: first
            ? 'Today\n\nQuestion: hello'
            : variant === 'background'
              ? 'New ' + prompt
              : variant === 'mask'
                ? prompt.replace('hi', 'hidden')
                : prompt
        }
      );
    const one = begin(true);
    assert.equal(one.claim(process.execPath, 1), undefined);
    assert.ok(one.possible);
    one.offer(
      'existing',
      () => {
        closed++;
      },
      () => true
    );
    if (variant === 'overlap') begin(true).finish();
    if (variant === 'tool') {
      one.block('tool');
      one.block('item');
      assert.deepEqual(reasons, ['pending', 'cold', 'tool']);
    }
    one.finish(variant === 'failed' ? undefined : { answer: 'hi' });
    if (variant === 'revoke') share.abort();
    if (variant === 'delete') retireThread('sample');
    const two = begin(false);
    assert.equal(
      two.claim(process.execPath, variant === 'catalog' ? 2 : 1),
      variant === 'reuse' ? 'existing' : undefined,
      variant
    );
    two.finish();
    assert.equal(closed, 1, variant);
    assert.equal(reused, variant === 'reuse' ? 1 : 0);
  }
});
test('idle providers release their private home on eviction, revocation and timeout', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const closed: number[] = [];
  const controls = Array.from({ length: 4 }, (_, i) => {
    const control = new AbortController();
    const tx = beginThread(
      'idle-' + i,
      control.signal,
      mkdtempSync(join(root, 'idle-')),
      () => assert.fail(),
      {
        agent,
        context: {},
        turns: [],
        prompt: 'Question: hello',
        question: 'hello'
      }
    );
    tx.claim(process.execPath, 1);
    tx.offer(
      {},
      () => {
        closed.push(i);
      },
      () => true
    );
    assert.equal(tx.finish({ answer: 'hi' }), true);
    return control;
  });
  assert.deepEqual(closed, [0]);
  controls[2].abort();
  assert.deepEqual(closed, [0, 2]);
  t.mock.timers.tick(90001);
  assert.deepEqual(closed, [0, 2, 1, 3]);
});

test('the live thread can compact beyond the cold budget, then rebuild after expiry', () => {
  const controller = new AbortController();
  let stopped = 0;
  function start(history: typeof turns, resume?: typeof turns) {
    const heading = history
      .map(
        (t) => (t.role === 'you' ? 'They said: ' : 'Uuli via Claude said, not a source: ') + t.text
      )
      .join('\n');
    const tx = beginThread(
      'expanded',
      controller.signal,
      mkdtempSync(join(root, 'expanded-')),
      () => {},
      {
        agent,
        context: 1,
        turns: history,
        resume,
        question: 'hello',
        prompt:
          'Today\n\n' +
          (heading ? 'The conversation so far:\n' + heading + '\n\n' : '') +
          'Question: hello'
      }
    );
    const reused = tx.claim(process.execPath, 1);
    assert.ok(tx.possible);
    tx.offer(
      'live',
      () => {
        stopped++;
      },
      () => true
    );
    tx.finish({ answer: 'hi' });
    return reused;
  }
  assert.equal(start(turns), undefined);
  const long = [...turns, ...turns];
  assert.equal(start([turns[0]], long), 'live');
  assert.equal(start(turns, [...long, ...turns]), 'live');
  retireThread('expanded');
  assert.equal(stopped, 1);
  assert.equal(start([turns[0]]), undefined);
  assert.equal(start([turns[0], ...turns]), 'live');
  retireThread('expanded');
  assert.equal(stopped, 2);
});

test('both providers retain a plain exchange but drop tool state before the next prompt', () => {
  for (const cli of ['claude', 'codex'] as const) {
    const profileDir = mkdtempSync(join(root, 'profile-'));
    const auth = join(profileDir, 'auth.json');
    if (cli === 'codex') writeFileSync(auth, '{}');
    for (const scenario of ['plain', 'tool', 'scope', 'account'] as const) {
      if (scenario === 'account' && cli !== 'codex') continue;
      const chat = cli + scenario;
      const phases: string[] = [];
      const signal = new AbortController().signal;
      const start = (first: boolean) =>
        beginThread(chat, signal, mkdtempSync(join(root, 'turn-')), () => phases.push('reused'), {
          agent: { cli, profileDir },
          state: (phase) => phases.push(phase),
          context: { folder: !first && scenario === 'scope' ? 'other' : 'project' },
          turns: first ? [] : turns.map((t) => ({ ...t, provider: cli })),
          question: first ? 'hello' : 'again',
          prompt: first
            ? 'Today\n\nQuestion: hello'
            : prompt.replace('Claude', cli === 'claude' ? 'Claude' : 'Codex')
        });
      const one = start(true);
      assert.equal(one.claim(process.execPath, ['finish_file']), undefined);
      if (scenario === 'tool') one.block('tool');
      if (one.possible)
        one.offer(
          'thread',
          () => {},
          () => true
        );
      assert.equal(one.finish({ answer: 'hi' }), scenario !== 'tool');
      if (scenario === 'account') writeFileSync(auth, '{"changed":true}');
      const two = start(false);
      assert.equal(
        two.claim(process.execPath, ['finish_file']),
        scenario === 'plain' ? 'thread' : undefined
      );
      assert.deepEqual(phases, [
        'pending',
        'cold',
        scenario === 'tool' ? 'tool' : 'held',
        'pending',
        ...(scenario === 'scope' || scenario === 'account' ? ['config'] : []),
        scenario === 'plain' ? 'reused' : scenario === 'tool' ? 'cold' : 'context'
      ]);
      two.finish();
    }
  }
});

test('a new minute updates the live question, but other background changes still retire the thread', async () => {
  const { todayLine } = await import('../src/lib/server/today.ts');
  const controller = new AbortController();
  const now = new Date(2026, 11, 12, 8, 15);
  const later = new Date(+now + 60000);
  const shifted = new Date(+later);
  shifted.getTimezoneOffset = () => now.getTimezoneOffset() + 60;
  const phases: string[] = [];
  const start = (time: Date, first: boolean, background = 'Same') =>
    beginThread('time', controller.signal, mkdtempSync(join(root, 'clock-')), () => {}, {
      now: time,
      agent,
      context: {},
      turns: first ? [] : turns,
      prompt:
        todayLine(time) +
        '\n\n' +
        background +
        '\n\n' +
        (first ? 'Question: hello' : prompt.slice('Today\n\n'.length)),
      question: first ? 'hello' : 'again',
      state: (s) => phases.push(s)
    });
  for (const [time, bg, reuse] of [
    [later, 'Same', true],
    [later, 'Other', false],
    [shifted, 'Same', false],
    [new Date(+later + 86400000), 'Same', false]
  ] as const) {
    const first = start(now, true);
    first.claim(process.execPath, 1);
    first.offer(
      'ready',
      () => {},
      () => true
    );
    assert.ok(first.finish({ answer: 'hi' }));
    const next = start(time, false, bg);
    assert.equal(next.claim(process.execPath, 1), reuse ? 'ready' : undefined);
    if (reuse) assert.equal(next.question, todayLine(later) + '\n\nQuestion: again');
    next.finish();
  }
  assert.ok(phases.includes('clock') && phases.includes('background'));
});

test('a zero-origin SVG viewport in assistant history is geometry, other long numbers stay private', async () => {
  const { maskRuns, KEPT_ON_MAC } = await import('../src/lib/server/their-words.ts');
  const opts = { links: false, assistantHistory: true };
  const svg = '  <svg viewBox="0 0 320 240" role="img">';
  assert.equal(maskRuns(svg, KEPT_ON_MAC, opts), svg);
  assert.match(maskRuns(svg, KEPT_ON_MAC), /number kept/);
  for (const line of [
    '0 0 320 240',
    '<svg data-viewBox="0 0 320 240">',
    '<svg viewBox="12345678">',
    '<svg viewBox="0 0 320 2400 1">',
    svg + ' 34567890'
  ])
    assert.match(maskRuns(line, KEPT_ON_MAC, opts), /number kept/);
});

test('developer handoff binds tool outcomes to the selected account and revision', async () => {
  const { beginDeveloperStatus, developerStatus } =
    await import('../src/lib/server/ai/developer-status.ts');
  const prior = beginDeveloperStatus('work', 'codex', 'primary', 'same');
  prior.configure(['studio']);
  prior.update('unknown', 'connected');
  prior.update('studio', 'connected');
  prior.result(true);
  prior.result(false);
  prior.finish();
  assert.equal(developerStatus('work', 'another'), undefined);
  assert.deepEqual(developerStatus('work', 'primary'), [{ name: 'studio', status: 'connected' }]);
  const next = beginDeveloperStatus('work', 'codex', 'primary', 'same');
  assert.match(next.previous, /1 successful tool results and 1 failures/);
  next.result(true);
  next.finish();
  assert.equal(beginDeveloperStatus('work', 'codex', 'primary', 'changed').previous, '');
  assert.equal(beginDeveloperStatus('work', 'claude', 'another', 'same').previous, '');
});
