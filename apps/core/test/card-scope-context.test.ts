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

const { default: Card } = await import('../src/lib/permits/OrchestrationCard.svelte');
hooks.deregister();
test('stopping workers names their folder and marks the destructive decision', () => {
  const review = {
    action: 'stop',
    runs: [{ id: 'one', workers: ['Robin'], title: 'Check trees', folder: 'Orchard' }]
  };
  const html = render(Card, {
    props: { review, title: 'Stop?', detail: '', busy: false, reply: async () => {} } as never
  }).body;
  assert.match(html, /data-tone="danger"/);
  assert.match(html, /Orchard/);
});
test('permissions disclose profile and prerequisite switches before approval', async () => {
  const read = (name: string) => readFileSync('src/lib/' + name + '.svelte', 'utf8');
  assert.match(read('chats/PermissionCard'), /Also enables/);
  for (const name of [
    'permits/PermitCard',
    'chats/PageOptions',
    'chats/PermissionCard',
    'chats/ReadAskCard',
    'chats/WorkSession',
    'chats/CommandApproval'
  ])
    assert.match(read(name), /scope-labels/);
  assert.match(read('permits/PermitCard'), /profileLabel/);
  const { scopeLabels } = await import('#lib/permits/scope-labels.ts');
  assert.equal(scopeLabels.continue, 'Allow & continue');
  assert.equal(scopeLabels.no, 'Not now');
  const event = read('chats/CalendarCard');
  assert.ok(event.indexOf('When') > 0 && event.indexOf('When') < event.indexOf('action-footer'));
});
