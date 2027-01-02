import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { marks, markPath, acpMark, type ProviderMarkId } from '../src/lib/chats/provider-marks.ts';
import { ACP_PRESET_UI } from '../src/lib/settings/acp-presets.ts';

test('registered ACP presets and directory names resolve to local provider artwork', () => {
  for (const preset of ACP_PRESET_UI) assert.ok(acpMark(preset.id), preset.id);
  assert.equal(acpMark('claude-agent-acp'), 'claude');
  assert.equal(acpMark('Google Antigravity'), 'agy');
  assert.equal(acpMark('GitHub Copilot'), 'github-copilot-cli');
  assert.equal(acpMark('Gemini CLI'), 'gemini');
  assert.equal(acpMark('Custom Gemini wrapper'), undefined);
  assert.equal(acpMark('../codex'), undefined);
  for (const id of Object.keys(marks) as ProviderMarkId[]) {
    assert.equal(acpMark(marks[id].label), id);
    const svg = readFileSync(new URL('../static' + markPath(id), import.meta.url), 'utf8');
    assert.match(svg, /<svg\b/);
    assert.doesNotMatch(
      svg,
      /<script|<foreignObject|\shref=|\son\w+=|url\((?!#)|@import|<!DOCTYPE/i
    );
  }
});

test('composer profiles show the saved ACP name and preserve native login labels', async () => {
  const { profileName } = await import('../src/lib/chats/progress.ts');
  assert.equal(acpMark('Kiro'), 'kiro-cli');
  assert.equal(profileName({ cli: 'acp', label: 'Kiro' }), 'Kiro');
  assert.equal(profileName({ cli: 'acp', label: 'Studio' }, false), 'Studio');
  assert.equal(profileName({ cli: 'claude', label: 'Work' }), 'Claude · Work');
  assert.equal(profileName({ cli: 'codex', label: 'Default' }, false), 'Codex');
});
