import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';
import { compile } from 'svelte/compiler';
import { render } from 'svelte/server';

const hooks = registerHooks({
  load(url, context, next) {
    if (url.endsWith('/permits.svelte.ts'))
      return { shortCircuit: true, format: 'module', source: 'export function answer(){}' };
    if (!url.endsWith('.svelte')) return next(url, context);
    const filename = fileURLToPath(url);
    return {
      shortCircuit: true,
      format: 'module',
      source: compile(readFileSync(filename, 'utf8'), { filename, generate: 'server' }).js.code
    };
  }
});

const { default: Card } = await import('../src/lib/permits/QuestionCard.svelte');
hooks.deregister();
function question(multiple = false, detail = 'Choose a route.', recovered = false) {
  const props = {
    ask: { server: 'Orchard', recovered },
    questions: [
      {
        id: 'route',
        question: 'Which path?',
        detail,
        multiple,
        choices: [{ label: 'North' }, { label: 'South' }]
      }
    ]
  };
  return render(Card, { props: props as never }).body;
}
test('instant choices show context and the reply cue without a redundant submit button', () => {
  const html = question();
  assert.match(html, /Choose a route/);
  assert.doesNotMatch(html, /<details|Send answer/);
  assert.match(html, /Choose an option to reply/);
  assert.match(html, /Shift\+Enter for new line/);
  assert.match(question(false, 'a'.repeat(221)), /<details[^>]*>.*More context/s);
  assert.doesNotMatch(question(false, 'a'.repeat(220)), /<details/);
});
test('multi-select and recovered replies retain confirmation', () => {
  assert.match(question(true), /Send answer/);
  assert.match(question(false, 'Pick one', true), /Send in new turn/);
});
