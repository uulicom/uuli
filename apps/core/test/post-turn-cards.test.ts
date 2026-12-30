import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { compile } from 'svelte/compiler';
import * as permissions from '../src/lib/chats/permissions.ts';

test('only a single outstanding decision on an idle answer can continue', () => {
  const cards = { permissions: 1, folders: 0, installs: 0, checks: 0, work: 0 };
  for (const key of Object.keys(cards) as (keyof typeof cards)[]) {
    const state = permissions.postTurn({ ...cards, [key]: cards[key] + 1 }, false);
    assert.equal(state.canContinue, false);
    assert.equal(state.showSetup, false);
  }
  assert.equal(permissions.postTurn(cards, false).canContinue, true);
  assert.equal(permissions.postTurn(cards, true).canContinue, false);
  assert.equal(permissions.postTurn({ ...cards, permissions: 0, work: 1 }, false).showSetup, false);
  assert.equal(permissions.postTurn({ ...cards, permissions: 0 }, false).showSetup, true);
});

test('the thread coordinates continuation across file, folder, permission, install and work controls', () => {
  const file = 'src/routes/(app)/chats/[id]/ChatWindow.svelte';
  const page = readFileSync(file, 'utf8');
  const output = compile(page, { filename: file, generate: 'client' }).js.code;
  assert.ok(output.includes('postTurn'));
  for (const component of [
    'PermissionCard',
    'ReadAskCard',
    'InstallCard',
    'ChangeSummary',
    'WorkBar'
  ]) {
    const tag = page.match(new RegExp('<' + component + '\\s[\\s\\S]*?/>'))?.[0];
    assert.ok(tag?.includes('cards.canContinue'), component);
  }
});
