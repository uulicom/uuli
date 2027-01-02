import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { compile } from 'svelte/compiler';
import { render } from 'svelte/server';
import type { ChatProfile } from '#lib/chats/models.ts';

const hooks = registerHooks({
  load(url, context, next) {
    if (!url.endsWith('.svelte')) return next(url, context);
    const filename = fileURLToPath(url);
    return {
      shortCircuit: true,
      format: 'module',
      source: compile(readFileSync(filename, 'utf8'), { filename, generate: 'server' }).js.code
    };
  }
});
const { default: RefreshModels } = await import('#lib/chats/RefreshModels.svelte');
hooks.deregister();

test('model refresh distinguishes empty, offline, stale and changed agents without showing private details', () => {
  const empty = { model: '', effort: '' };
  const profile: ChatProfile = {
    id: 'private-profile',
    cli: 'ollama',
    label: 'private label',
    saved: empty,
    inherited: empty,
    models: []
  };
  for (const [discovery, message] of [
    ['empty', 'No chat models installed'],
    ['offline', 'Ollama is offline'],
    ['cached', 'Showing cached models'],
    ['verify', 'Test this agent again']
  ] as const) {
    const { body } = render(RefreshModels, { props: { profile: { ...profile, discovery } } });
    assert.ok(body.includes(message), body);
    assert.match(body, /Refresh models/);
    assert.doesNotMatch(body, /private/);
  }
  assert.match(
    render(RefreshModels, { props: { profile: { ...profile, signInId: 'fixture' } } }).body,
    /disabled/
  );
});
