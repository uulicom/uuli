import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SOURCE_KINDS } from '@uuli/contract';
import { available, capabilities, FEATURE_IDS, os, type FeatureId, type Os } from '../src/index.ts';

const SYSTEMS: Os[] = ['darwin', 'win32', 'linux'];

// What works off the Mac today. A feature that gains a system moves into its list in the same
// change that flips its row in capabilities.ts.
const SHARED: FeatureId[] = [
  'tools',
  'git',
  'git-worktrees',
  'team-git',
  'agents',
  'browser',
  'files',
  'document-pdf',
  'document-markdown',
  'document-text',
  'document-word',
  'document-rtf',
  'document-opendocument',
  'document-sheet',
  'apps',
  'system',
  'screenshots',
  'agent-icon',
  'watch-pages',
  'watch-files',
  'watch-front-app',
  'watch-window-titles',
  'organize-trash',
  'organize-in-use',
  'open-item',
  'secrets',
  'show-in-folder',
  'add-to-calendar',
  'account-name',
  'phone-direct',
  // Kyutai's Pocket TTS program is built for all three.
  'scan-text',
  'image-convert',
  'word-documents',
  'uuli-voice'
];
const ON_LINUX: FeatureId[] = [...SHARED, 'choose-folder', 'defender'];
// Windows also has the readers that use its own stores (the registry, PowerShell) and the
// actions built on its own APIs.
const ON_WINDOWS: FeatureId[] = [
  ...SHARED,
  'choose-folder',
  'system-voice',
  'file-details',
  'voice-study-documents',
  'panel-capture',
  'panel-paste',
  // The messages switch reads chat app alerts alone on Windows.
  'messages',
  'alerts'
];

test('every scanner kind is a feature, and ids are short kebab-case words', () => {
  for (const kind of SOURCE_KINDS) assert.ok(FEATURE_IDS.includes(kind), kind);
  for (const id of FEATURE_IDS) assert.match(id, /^[a-z]+(-[a-z]+)*$/);
});

test('the Mac supports local model speech and disables system speech', () => {
  const caps = capabilities('darwin');
  assert.equal(caps.os, 'darwin');
  assert.equal(caps.machine, 'Mac');
  assert.deepEqual(Object.keys(caps.features), FEATURE_IDS);
  for (const id of FEATURE_IDS) {
    const { label } = caps.features[id];
    assert.ok(label.length > 0, id);
    if (id === 'system-voice') assert.equal(caps.features[id].available, false);
    else assert.deepEqual(caps.features[id], { available: true, label });
  }
});

test('on Windows only the features ported so far are on; the rest say why', () => {
  const caps = capabilities('win32');
  assert.equal(caps.machine, 'PC');
  for (const id of FEATURE_IDS) {
    const { label } = caps.features[id];
    const expected = ON_WINDOWS.includes(id)
      ? { available: true, label }
      : { available: false, reason: 'Not available on Windows yet', label };
    assert.deepEqual(caps.features[id], expected, id);
  }
});

test('on Linux only the features ported so far are on, and the reason names Linux', () => {
  const caps = capabilities('linux');
  assert.equal(caps.machine, 'computer');
  for (const id of FEATURE_IDS) {
    const { label } = caps.features[id];
    const expected = ON_LINUX.includes(id)
      ? { available: true, label }
      : { available: false, reason: 'Not available on Linux yet', label };
    assert.deepEqual(caps.features[id], expected, id);
  }
});

test('available agrees with capabilities on every system and defaults to this one', () => {
  for (const system of SYSTEMS) {
    const caps = capabilities(system);
    for (const id of FEATURE_IDS) assert.equal(available(id, system), caps.features[id].available);
  }
  assert.deepEqual(capabilities(), capabilities(os));
  for (const id of FEATURE_IDS) assert.equal(available(id), available(id, os));
});
