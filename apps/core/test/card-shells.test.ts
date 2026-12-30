import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { compile } from 'svelte/compiler';
import { scamStepsIn, stepsOf } from '../src/lib/chats/scam-steps.ts';
function card(name: string) {
  const filename = 'src/lib/chats/' + name + '.svelte';
  const source = readFileSync(filename, 'utf8');
  compile(source, { filename, generate: 'client' });
  return source;
}
test('dismissal hides only the current safety card without changing its list items', () => {
  const scamSteps = { steps: [{ text: 'Check messages', item: 'orchard' }] };
  const trail = { scamSteps, cardActions: [{ key: 'stepsDismissed:0:fruit' }] };
  assert.equal(scamStepsIn(trail), null);
  assert.deepEqual(stepsOf(trail), {});
  assert.deepEqual(scamStepsIn({ scamSteps }), scamSteps);
  assert.match(card('ScamSteps'), /stepsDismissed/);
});
test('draft controls and calendar or command actions use the shared buttons', () => {
  for (const name of ['DraftCard', 'MoveTooCard', 'CalendarCard', 'CommandApproval']) {
    const source = card(name);
    assert.match(source, /<ActionCard/);
    assert.match(source, /<Button/);
    if (name === 'DraftCard')
      assert.match(source, /\{#snippet headerEnd\(\)\}[^]*Hide[^]*\{\/snippet\}/);
  }
});
test('checkout options scroll independently of Start and the composer', () => {
  const source = card('WorkStart');
  assert.match(source, /max-h-\[30vh\].*overflow-y-auto/);
  assert.match(source, /sticky.*inset-be-0/);
});
