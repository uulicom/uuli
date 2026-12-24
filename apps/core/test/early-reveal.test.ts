// The reveal is shown as soon as its script is written (2026-12-02): everything the AI streamed up
// to the end of "script" is closed and parsed, while topics and categories are still coming.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { wordsFor } from '../src/lib/platform.ts';
import { PORTRAIT_SYSTEM } from '../src/lib/server/reveal/write.ts';
import { earlyReveal, revealSystem } from '../src/lib/server/think.ts';

const whole = {
  headline: 'You bake on Saturdays.',
  name: 'Robin',
  chapters: [
    {
      id: 'c1',
      title: 'Flour',
      subtitle: 'A weekend habit',
      observationIds: ['o1'],
      attention: 0.4
    }
  ],
  observations: [
    {
      id: 'o1',
      claim: 'You bake for the market.',
      evidence: [{ source: 'files', detail: '12 recipes, one "with a ] bracket" and a \\" quote' }],
      why: 'Habit.',
      confidence: 'high',
      bucket: 'interests',
      attention: 0.4,
      chapterId: 'c1'
    }
  ],
  questions: ['Do you sell at the market?'],
  script: [
    { id: 'b0', kind: 'open', text: 'Hi Robin.' },
    { id: 'b1', kind: 'observation', text: 'Twelve recipes [and counting].', observationId: 'o1' }
  ],
  topics: [{ id: 't1', name: 'Sourdough starters', bucket: 'interests' }],
  categories: [{ label: 'Bakery apps', bucket: 'interests' }]
};
const json = JSON.stringify(whole);

test('nothing is shown until the script is complete', () => {
  const scriptAt = json.indexOf('"script"');
  for (const cut of [10, scriptAt - 5, scriptAt + 20, json.indexOf('"topics"') - 3]) {
    assert.equal(earlyReveal(json.slice(0, cut)), null, `cut at ${cut}`);
  }
});

test('the reveal comes whole once the script closes, brackets inside strings and all', () => {
  const r = earlyReveal(json.slice(0, json.indexOf('"topics"') + 4));
  assert.ok(r);
  assert.equal(r.headline, whole.headline);
  assert.equal(r.script.length, 2);
  assert.equal(r.observations[0].evidence[0].detail, whole.observations[0].evidence[0].detail);
  assert.equal(r.topics, undefined);
});

test('an answer with no observations or an empty script is not shown early', () => {
  const thin = JSON.stringify({ ...whole, observations: [] });
  assert.equal(earlyReveal(thin.slice(0, thin.indexOf('"topics"'))), null);
  const quiet = JSON.stringify({ ...whole, script: [] });
  assert.equal(earlyReveal(quiet.slice(0, quiet.indexOf('"topics"'))), null);
});

test('both reveal prompts offer later work within Uuli and limit the reveal to supplied evidence', () => {
  for (const system of [PORTRAIT_SYSTEM, revealSystem(wordsFor('Mac'))]) {
    assert.match(system, /chat with file changes enabled/);
    assert.match(system, /reveal itself uses the evidence supplied here and takes no action/);
    assert.doesNotMatch(
      system,
      /cannot make anything but writing|can only show files|never photos or pictures/
    );
  }
});

test('Reveal progress accepts only structured answer fragments from Codex and Claude', async () => {
  const { revealDelta } = await import('#lib/server/reveal/request.ts');
  const delta = '{"chapters":[';
  assert.equal(
    revealDelta({ type: 'item.updated', item: { type: 'agent_message' }, delta }),
    delta
  );
  assert.equal(revealDelta({ type: 'item.updated', item: { type: 'reasoning' }, delta }), '');
  assert.equal(revealDelta({ type: 'item.started', item: { type: 'agent_message' }, delta }), '');
  assert.equal(revealDelta({ event: { delta: { partial_json: delta } } }), delta);
  assert.equal(revealDelta({ event: { delta: { text: delta } } }), '');
});

test('interrupted summary requires every linked receipt and discards unfinished beats', async () => {
  const { recoverSummary, compactSummary } = await import('#lib/server/think.ts');
  const cut = json.slice(0, json.indexOf('"script"') + 12).replace('interests', 'making');
  assert.equal(recoverSummary(cut)?.observations.length, 1);
  assert.equal(recoverSummary(cut.replace('["o1"]', '["o1","missing"]')), null);
  assert.equal(recoverSummary(cut.replace('"files"', '"arbitrary"')), null);
  assert.equal(recoverSummary(cut.slice(0, cut.indexOf('Habit.'))), null);
  const big = '## Tools\n' + '- a long line\n'.repeat(5000) + '## Music\n- Jazz';
  const small = compactSummary(big);
  assert.ok(small.length <= 12000);
  assert.ok(small.endsWith('## Music\n- Jazz'));
});
test('a fresh story can still write after 90s, pings and whitespace cannot keep it alive', async (t) => {
  const { storyWatch } = await import('#lib/server/reveal/request.ts');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const watch = storyWatch(90_000);
  t.mock.timers.tick(34_589);
  watch.event({ event: { delta: { partial_json: '{"chapters":[' } } });
  t.mock.timers.tick(65000);
  assert.equal(watch.signal.aborted, false);
  watch.event({ type: 'ping' });
  watch.event({ event: { delta: { partial_json: '  ' } } });
  t.mock.timers.tick(25000);
  assert.equal(watch.expired(), true);
  watch.close();
  const ctrl = new AbortController();
  const next = storyWatch(90000, ctrl.signal);
  ctrl.abort();
  assert.ok(next.signal.aborted);
  assert.equal(next.expired(), false);
  next.close();
});
