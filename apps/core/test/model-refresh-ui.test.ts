import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { mock, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { compile } from 'svelte/compiler';
import { createRawSnippet } from 'svelte';
import { render } from 'svelte/server';
import type { ChatProfile } from '#lib/chats/models.ts';

const hooks = registerHooks({
  load(url, context, next) {
    if (!new URL(url).pathname.endsWith('.svelte')) return next(url, context);
    const filename = fileURLToPath(url);
    return {
      shortCircuit: true,
      format: 'module',
      source: compile(readFileSync(filename, 'utf8'), { filename, generate: 'server' }).js.code
    };
  }
});
const { default: RefreshModels } = await import('#lib/chats/RefreshModels.svelte');
interface DropdownProps {
  label: string;
  disabled?: boolean;
  onchange: (value: string) => void;
}
const dropdowns: DropdownProps[] = [];
mock.module('#lib/ui/Dropdown.svelte', {
  exports: { default: (_renderer: unknown, props: DropdownProps) => dropdowns.push(props) }
});
const { default: TeamLogins } = await import('#lib/chats/TeamLogins.svelte');
hooks.deregister();

test('changing or clearing team reasoning keeps an unlisted model pinned', () => {
  const empty = { model: '', effort: '' };
  const profile: ChatProfile = {
    id: 'work',
    cli: 'claude',
    label: 'Work',
    saved: empty,
    inherited: empty,
    models: []
  };
  const model = 'claude-opus-5-6';
  const choices = { claude: { model, effort: 'high' } };
  const value = { claude: profile.id };
  const models = { profiles: [profile], primary: profile.id, choice: null };
  for (const effort of ['medium', '']) {
    dropdowns.length = 0;
    assert.match(render(TeamLogins, { props: { models, value, choices } }).body, /Reasoning/);
    const reasoning = dropdowns.find((item) => item.label.endsWith(' team reasoning'));
    assert.ok(reasoning && !reasoning.disabled);
    reasoning.onchange(effort);
    assert.deepEqual(choices.claude, { model, effort });
    assert.equal(value.claude, profile.id);
  }
});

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
    ['fallback', 'Showing default choices'],
    ['empty', 'No chat models installed'],
    ['offline', 'Ollama is offline'],
    ['cached', 'Showing cached models'],
    ['verify', 'Test this agent again']
  ] as const) {
    const children = createRawSnippet(() => ({
      render: () => '<select aria-label="Model"></select>'
    }));
    const { body } = render(RefreshModels, {
      props: { profile: { ...profile, discovery }, children }
    });
    assert.ok(body.includes(message), body);
    assert.match(body, /aria-label="Model".*aria-label="Refresh models".*role="status"/s);
    assert.doesNotMatch(body, /private/);
  }
  assert.match(
    render(RefreshModels, { props: { profile: { ...profile, signInId: 'fixture' } } }).body,
    /disabled/
  );
});
