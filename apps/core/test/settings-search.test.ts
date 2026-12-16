import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findSettings, sectionFor, settings } from '../src/lib/settings/catalog.ts';
import { suggestedPreference } from '../src/lib/settings/preferences.ts';
import { useThrowawayHome } from './home.ts';
useThrowawayHome('settings-search', { closeMemory: true });
test('search by goal, legacy name or source opens a specific setting', () => {
  for (const [query, id] of Object.entries({
    'SOUND like me': 'writing',
    'let my ai study how i write': 'writing',
    'learn from my chats': 'learns',
    Slack: 'messages',
    pill: 'pill',
    HUD: 'pill',
    'turn off heads-up display': 'pill',
    'voice shortcut': 'pill',
    'voice walkthrough': 'pill',
    'ask uuli shortcut': 'pill',
    'agent shortcut': 'pill',
    'dictation setup': 'pill',
    microphone: 'pill',
    'mic input': 'pill',
    Parakeet: 'dictation-models',
    'whisper large': 'dictation-models',
    'custom vocabulary': 'vocabulary',
    'dictation spelling': 'vocabulary',
    'hide floating circle': 'pill',
    'software updates': 'updates',
    diagnostics: 'diagnostics',
    'help and support': 'diagnostics',
    'crash logs': 'diagnostics',
    'export diagnostics': 'diagnostics',
    calendar: 'calendar',
    permissions: 'permissions',
    undo: 'changed',
    'people’s names': 'names'
  })) {
    assert.equal(findSettings(query, false)[0]?.id, id, query);
  }
  assert.equal(findSettings('nonexistent', true).length, 0);
  assert.equal(findSettings('debug', false).length, 0);
  assert.equal(new Set(settings.map((s) => s.id)).size, settings.length);
  for (const item of settings) assert.equal(sectionFor(item.id)[0], item.section, item.id);
  for (const anchor of [
    'connect',
    'permissions',
    'day',
    'voice',
    'learns',
    'rules',
    'read',
    'look',
    'data',
    'left',
    'changed'
  ])
    assert.notEqual(sectionFor(anchor)[0], 'overview');
});
test('offer only simple preferences from a whole message', () => {
  assert.ok(suggestedPreference('I prefer morning meetings.'));
  assert.ok(suggestedPreference('I like concise answers'));
  for (const text of [
    'I prefer morning meetings. This is private.',
    'I like my doctor',
    'Someone said I prefer morning meetings',
    'I prefer morning meetings?'
  ])
    assert.equal(suggestedPreference(text), false);
});
test('only automatic mode authorizes saving, including after an explicit opt-out', async () => {
  const { learningOn, learningMode, setLearning } = await import('../src/lib/server/learned.ts');
  assert.equal(await learningMode(), 'ask');
  assert.equal(await learningOn(), false);
  for (const [on, ask, mode] of [
    [true, false, 'automatic'],
    [false, false, 'manual'],
    [false, true, 'ask']
  ] as const) {
    await setLearning({ on, ask, removeAll: false });
    assert.equal(await learningMode(), mode);
    assert.equal(await learningOn(), on);
  }
});
test('a reveal preserves settings-only choices without restoring a removed agent', async () => {
  const { accessAfterRun } = await import('../src/lib/server/pipeline.ts');
  const prefs = {
    liveCalendar: false,
    pillSees: true,
    liveInstalls: false,
    agentOwnSetup: true,
    writeDefaults: false,
    titlesOnly: ['/example'],
    aiSaves: false
  };
  const choice = { sources: {}, folders: [] };
  const saved = accessAfterRun(choice, { ...choice, ...prefs, agent: { cli: 'codex' } });
  assert.deepEqual(JSON.parse(JSON.stringify(saved)), { ...choice, ...prefs, photos: false });
  assert.equal(accessAfterRun(choice, { ...choice, photos: true }).photos, true);
  assert.equal(
    accessAfterRun({ ...choice, photos: false }, { ...choice, photos: true }).photos,
    false
  );
});
