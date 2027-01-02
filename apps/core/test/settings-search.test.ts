import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  availableSetting,
  findSettings,
  highlighted,
  sectionFor,
  settingGroup,
  settings,
  settingsFor
} from '../src/lib/settings/catalog.ts';
import { suggestedPreference } from '../src/lib/settings/preferences.ts';
import { useThrowawayHome } from './home.ts';
useThrowawayHome('settings-search', { closeMemory: true });
test('installed agent names open the ACP section directly on desktop', () => {
  for (const os of ['darwin', 'linux', 'win32']) {
    for (const query of ['Muse', 'Meta Muse Code', 'Kiro', 'OpenCode', 'ACP']) {
      assert.equal(findSettings(query, true, os, true)[0]?.id, 'acp', query);
    }
    assert.equal(findSettings('Connect Grok Build', true, os, true)[0]?.id, 'profiles');
  }
  assert.equal(availableSetting('acp', true, 'darwin', false), false);
});

test('Linux search matches in-chat dictation, signed updates and the available sources', () => {
  const first = (query: string) => findSettings(query, false, 'linux')[0];
  assert.equal(first('dictation').id, 'speech');
  assert.equal(first('microphone').id, 'microphone');
  assert.equal(first('rpm').id, 'updates');
  assert.equal(findSettings('software updates', false, 'win32')[0].id, 'updates');
  assert.match(first('updates').about, /package/);
  assert.equal(first('installed apps').title, 'Installed apps');
  assert.equal(first('Firefox').id, 'source-browser');
  assert.match(first('AI agents').about, /Codex and Grok Build sessions/);
  assert.match(first('AI agents').about, /Your day shows Claude Code projects/);
  assert.equal(first('window titles').id, 'window-titles');
  assert.match(settingGroup(first('window titles'), 'linux'), /Note my day/);
  for (const term of ['music', 'calendar', 'read my mail', 'read chat messages'])
    assert.match(first(term).about, /Not available on Linux/, term);
  assert.equal(first('dictation models').id, 'dictation-models');
  assert.equal(findSettings('rpm', false, 'darwin').length, 0);
  for (const row of settingsFor('linux')) {
    if (availableSetting(row.id, false, 'linux'))
      assert.equal(first(row.title)?.id, row.id, row.title);
  }
});
test('search by goal, legacy name or source opens a specific setting', () => {
  for (const [query, id] of Object.entries({
    'SOUND like me': 'writing',
    'let my ai study how i write': 'writing',
    'learn from my chats': 'learns',
    concurrent: 'agent-concurrency',
    workers: 'agent-concurrency',
    parallel: 'agent-concurrency',
    Slack: 'messages',
    pill: 'pill',
    HUD: 'pill',
    'turn off heads-up display': 'pill',
    'voice shortcut': 'pill',
    'voice walkthrough': 'pill',
    escape: 'cancel-shortcut',
    'cancel shortcut': 'cancel-shortcut',
    'ask uuli shortcut': 'ask-shortcut',
    'agent shortcut': 'ask-shortcut',
    'dictation setup': 'pill',
    microphone: 'microphone',
    'mic input': 'microphone',
    Parakeet: 'dictation-models',
    'whisper large': 'dictation-models',
    'custom vocabulary': 'vocabulary',
    'dictation spelling': 'vocabulary',
    'hide floating circle': 'show-pill',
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
test('search finds individual settings and keeps their group context', () => {
  for (const query of [
    'Open Brain',
    'open br',
    'OpenBrain',
    'import open-brain',
    'brain open',
    'where do I find Open Brain?'
  ]) {
    const matches = findSettings(query, false);
    assert.deepEqual(
      matches.map((r) => r.id),
      ['open-brain'],
      query
    );
    assert.equal(settingGroup(matches[0]), 'Privacy & data › Your data');
  }
  for (const [query, id] of Object.entries({
    'full text': 'full-text',
    'full disk access': 'permission-fulldisk',
    'read attachments': 'attachments',
    'inside documents': 'documents',
    'git repositories': 'source-git',
    bank: 'topic-money',
    'eleven labs': 'elevenlabs',
    'clear local memory': 'reset',
    'change files': 'write'
  }))
    assert.equal(findSettings(query, false)[0]?.id, id, query);
  for (const row of settings.filter((r) => r.parent)) {
    assert.ok(
      settings.some((group) => group.id === row.parent && group.section === row.section),
      row.id
    );
  }
});

test('each public label leads back to its own control on the supported platform', () => {
  for (const row of settings) {
    const os =
      row.id === 'on-close'
        ? 'linux'
        : ['window-titles', 'open-at-login', 'floating-hud'].includes(row.id)
          ? 'win32'
          : 'darwin';
    assert.equal(findSettings(row.title, row.id === 'debug', os)[0]?.id, row.id, row.title);
  }
  assert.equal(findSettings('window titles', false, 'darwin')[0]?.id, 'permission-accessibility');
  assert.equal(findSettings('window titles', false, 'win32')[0]?.id, 'window-titles');
  assert.ok(!findSettings('vault', true).length);
  assert.ok(!findSettings('read attachments', false, 'win32').length);
});

test('Windows search and overview point to controls that work here', () => {
  for (const row of settingsFor('win32').filter((r) => availableSetting(r.id, false, 'win32'))) {
    assert.doesNotMatch(row.title + row.about, /\bMac\b|Apple Mail/);
    if (row.id !== 'dictation-models') assert.doesNotMatch(row.title + row.about, /[Dd]ictation/);
    assert.equal(findSettings(row.title, false, 'win32')[0]?.id, row.id, row.title);
  }
  for (const query of ['Full Disk Access', 'Calendar', 'WhatsApp', 'vault', 'show pill']) {
    assert.deepEqual(findSettings(query, false, 'win32'), [], query);
  }
  assert.equal(findSettings('dictation', false, 'win32')[0].id, 'dictation-models');
  assert.equal(findSettings('Teams', false, 'win32')[0]?.id, 'messages');
  assert.equal(findSettings('ctrl alt u', false, 'win32')[0]?.id, 'pill');
});

test('search matches whole terms or prefixes and highlights the original words', () => {
  assert.ok(!findSettings('AI', false).some((r) => r.id === 'mail'));
  assert.deepEqual(findSettings('open zzz', false), []);
  assert.deepEqual(findSettings('  ... ', false), []);
  const parts = highlighted('Bring your Open Brain', 'open br');
  assert.equal(parts.map((part) => part.text).join(''), 'Bring your Open Brain');
  assert.deepEqual(
    parts.filter((part) => part.hit).map((part) => part.text),
    ['Open', 'Brain']
  );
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
    pillMaskText: false,
    pillWarmText: false,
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

test('related settings reuse a local index, ignore weak guesses and retry failed loads', async () => {
  const { POST } = await import('../src/routes/api/settings/search/+server.ts');
  const { useEmbedder } = await import('@uuli/models');
  async function search(query: string) {
    const request = new Request('http://localhost/api/settings/search', {
      method: 'POST',
      body: JSON.stringify({ query })
    });
    return (await (await POST({ request })).json()).ids;
  }
  assert.deepEqual(await search('no model here'), []);
  let builds = 0;
  useEmbedder(async (texts, opts) => {
    if (opts.query) return [texts[0] === 'unrelated question' ? [0, 0, 1] : [1, 0, 0]];
    builds++;
    if (builds === 1) throw Error('model unavailable');
    assert.ok(texts.every((text) => !text.includes('Chat diagnostics')));
    return texts.map((text) => (text.includes('Open Brain') ? [1, 0, 0] : [0, 1, 0]));
  });
  try {
    assert.deepEqual(await search(''), []);
    assert.deepEqual(await search('bring in my old thoughts'), []);
    assert.deepEqual(await search('bring in my old thoughts'), ['open-brain']);
    assert.deepEqual(await search('unrelated question'), []);
    assert.equal(builds, 2);
  } finally {
    useEmbedder(null);
  }
});

test('desktop startup controls are discoverable only on the relevant platforms', () => {
  for (const os of ['win32', 'linux']) {
    assert.equal(findSettings('autostart', false, os)[0]?.id, 'open-at-login');
    assert.equal(availableSetting('on-close', false, os), os === 'linux');
  }
  assert.equal(availableSetting('open-at-login', false, 'darwin'), false);
});

test('desktop HUD has a searchable control outside the Mac pill settings', () => {
  for (const os of ['win32', 'linux']) {
    assert.equal(findSettings('Floating HUD', false, os)[0].id, 'floating-hud');
  }
  assert.equal(availableSetting('floating-hud', false, 'darwin'), false);
});

test('Mac typing preferences are separate from dictation', () => {
  for (const query of ['autocorrect', 'spellcheck', 'check spelling while typing']) {
    assert.equal(findSettings(query, false, 'darwin')[0]?.id, 'spelling');
  }
  for (const os of ['win32', 'linux']) assert.equal(availableSetting('spelling', false, os), false);
});
