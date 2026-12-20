// The heading of "What this answer changed" counts what is done beside what waits, so a card with
// one change done never says nothing changed. Every file name here is invented.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  draftInFile,
  changeCard,
  changeGroups,
  changeSummary,
  commandHeading,
  commandResult,
  discardLabel,
  previewLabel,
  savedFileLabel,
  proposedAction
} from '../src/lib/chats/change-head.ts';
import type { WorkItem, WorkSet } from '../src/lib/chats/work.svelte.ts';

const item = (state: WorkItem['state'], over: Partial<WorkItem> = {}): WorkItem => ({
  id: `w-${Math.random()}`,
  kind: 'edit',
  shown: 'Invoices/2026-10 Orchard Lane.md',
  state,
  added: 1,
  removed: 1,
  diff: [],
  ...over
});

test('approval names the pending file operation', () => {
  for (const [kind, head, button] of [
    ['create', 'Save this file?', 'Save file'],
    ['edit', 'Save changes to this file?', 'Save changes'],
    ['write', 'Replace this file?', 'Replace file'],
    ['move', 'Move this file?', 'Move file'],
    ['delete', 'Move this file to the Trash?', 'Move to Trash'],
    ['command', 'Run this command?', 'Run command'],
    ['check', 'Run this check?', 'Run check'],
    ['commit', 'Commit these changes?', 'Commit changes']
  ] as const) {
    const row = item('waiting', { kind });
    assert.deepEqual(changeCard([row], 0), { head, button });
    assert.notEqual(proposedAction(row), 'Deleted');
  }
});

test('counts only changes the approval will make, keeping folder permission separate', () => {
  const file = item('waiting', { kind: 'create' });
  const folder = item('waiting', { folder: '/Users/x/Invoices' });
  const edit = item('waiting');
  assert.equal(changeCard([file, file], 0).button, 'Save 2 files');
  assert.equal(changeCard([edit, edit], 0).button, 'Save changes to 2 files');
  assert.deepEqual(changeCard([file, edit], 0), {
    head: 'Review 2 changes',
    button: 'Apply 2 changes'
  });
  assert.deepEqual(changeCard([folder], 1), {
    head: '1 folder needs permission',
    button: undefined
  });
  assert.deepEqual(changeCard([item('applied'), folder, file], 1), {
    head: '1 completed, 1 pending, 1 folder needs permission',
    button: 'Save file'
  });
  assert.equal(changeCard([item('applied'), edit], 0).head, '1 completed, 1 pending');
  assert.equal(changeCard([item('applied')], 0).head, 'What Uuli changed');
  assert.equal(
    changeCard([item('applied', { kind: 'command' }), edit], 0).head,
    'Save changes to this file?'
  );
});

test('only a new PDF uses Save PDF, never a replacement', () => {
  const doc = { name: 'PDF', bytes: 500, pages: 2 };
  assert.equal(changeCard([item('waiting', { kind: 'create', doc })], 0).button, 'Save PDF');
  assert.equal(changeCard([item('waiting', { kind: 'write', doc })], 0).button, 'Replace file');
});

test('a folder decision covers its own files, while Discard covers every pending file', () => {
  const folder = { path: '/example/Notes', shown: '~/Notes' };
  const ready = item('waiting');
  const waiting = [
    item('waiting', { folder: folder.path }),
    item('waiting', { folder: folder.path })
  ];
  const done = [item('applied'), item('applied', { kind: 'create' })];
  const past = item('undone');
  const { groups, pending, completed } = changeGroups({
    items: [...done, ready, ...waiting, past],
    asks: [folder]
  });
  assert.deepEqual(
    groups.map((g) => g.items),
    [[ready], waiting, done, [past]]
  );
  assert.equal(discardLabel(pending), 'Discard 3 pending changes');
  assert.equal(discardLabel(groups[1].items.length), 'Discard 2 pending changes');
  assert.equal(discardLabel(1), 'Discard 1 pending change');
  assert.equal(completed, 2);
});

test('saved files have one status and new text files show plain lines', () => {
  const text = item('applied', {
    kind: 'create',
    added: 70,
    removed: 0,
    diff: [{ op: '+', text: 'Hello' }]
  });
  assert.equal(savedFileLabel(text), 'File saved · 70 lines');
  assert.equal(savedFileLabel({ ...text, added: 1 }), 'File saved · 1 line');
  assert.equal(previewLabel(text, false), 'Show lines');
  assert.equal(previewLabel(text, true), 'Hide lines');
  const pending = { ...text, state: 'waiting' } as const;
  assert.equal(savedFileLabel(pending), null);
  assert.equal(previewLabel(pending, false), 'Preview file');
  assert.equal(previewLabel(pending, true), 'Hide preview');
  for (const kind of ['edit', 'write'] as const) {
    assert.equal(previewLabel({ ...text, kind }, false), 'Show changes');
    assert.equal(previewLabel({ ...text, kind }, true), 'Hide changes');
  }
  const doc = { ...text, binary: true, doc: { name: 'PDF', bytes: 100 }, diff: [] };
  assert.equal(savedFileLabel(doc), 'File saved');
  assert.equal(previewLabel(doc, false), null);
  assert.equal(previewLabel({ ...doc, source: 'Example' }, false), 'Show source text');
  assert.equal(
    previewLabel({ ...doc, source: 'v1, WAV file, 256 bytes' }, false),
    'Show file details'
  );
  for (const kind of ['move', 'delete', 'commit', 'command', 'check'] as const)
    assert.equal(savedFileLabel({ ...text, kind }), null);
});

test('only matching, complete new text files take the place of an expanded draft', () => {
  const file = item('waiting', {
    kind: 'create',
    diff: [
      { op: '+', text: 'Garden' },
      { op: '+', text: 'plan' }
    ]
  });
  const matches = (overrides: Partial<typeof file> = {}) =>
    draftInFile('Garden\r\nplan\n', [
      { id: 's', message: 'm', mode: 'ask', at: '', items: [{ ...file, ...overrides }] }
    ]);
  assert.equal(matches(), true);
  assert.equal(matches({ state: 'applied' }), true);
  assert.equal(matches({ state: 'discarded' }), false);
  assert.equal(matches({ kind: 'edit' }), false);
  assert.equal(matches({ diff: [...file.diff, { op: '…', text: '2 more lines' }] }), false);
  assert.equal(matches({ diff: [{ op: '+', text: 'Garden' }] }), false);
});

const workSet = (items: WorkItem[], mode: WorkSet['mode'] = 'ask', id = 'a'): WorkSet => ({
  items,
  mode,
  id,
  message: null,
  at: '',
  code: 'review'
});

test('one summary covers separate saves, combined revisions and multiple sets', () => {
  const edits = [item('applied'), item('applied')];
  for (const mode of ['ask', 'session'] as const) {
    const set = workSet(edits, mode);
    for (const message of [null, 'answer']) {
      const summary = changeSummary([{ ...set, message }]);
      assert.equal(summary.label, '2 changes');
      assert.equal(summary.file, edits[0].shown);
      assert.equal(summary.visible.length, 0);
      assert.deepEqual(summary.folded[0].items, edits);
    }
  }
  assert.equal(changeSummary([workSet([item('applied', { revisions: 3 })])]).label, '3 changes');
  const many = changeSummary([
    workSet(edits),
    workSet([item('applied', { shown: 'other.md' })], 'session', 'b')
  ]);
  assert.equal(many.label, '3 changes · 2 files');
  assert.equal(many.folded.length, 2);
});
test('a single delivery stays visible, pending decisions stay visible and checks show their outcomes', () => {
  const done = item('applied');
  assert.equal(changeSummary([workSet([done])]).visible.length, 1);
  assert.equal(changeSummary([workSet([done], 'session')]).label, '1 change');
  const wait = item('waiting');
  const failed = item('applied', { kind: 'check', code: 1 });
  const pass = item('applied', { kind: 'check', code: 0 });
  const set = workSet([done, wait, failed, pass]);
  const summary = changeSummary([set]);
  assert.deepEqual(summary.visible[0].items, [wait]);
  assert.deepEqual(summary.activity, [failed, pass]);
  assert.deepEqual(commandHeading(summary.activity), { title: '2 checks', status: '1 failed' });
  assert.equal(summary.visible[0].code, 'review');
  assert.equal(summary.folded[0].code, undefined);
  assert.equal(summary.label, '1 change');
  assert.equal(set.items.length, 4);
});

test('nonzero exits, timeouts and stopped commands without edits are history', () => {
  const commands = [1, 126, 0].map((code) =>
    item('applied', { kind: 'command', code, changed: [] })
  );
  const timed = item('applied', { kind: 'command', timedOut: true, code: null });
  const stopped = item('applied', { kind: 'command', code: null });
  const all = [...commands, timed, stopped];
  const summary = changeSummary([workSet(all, 'session')]);
  assert.deepEqual(summary.visible, []);
  assert.deepEqual(summary.folded, []);
  assert.deepEqual(summary.activity, all);
  assert.deepEqual(commandHeading(all), {
    title: '5 commands',
    status: '2 nonzero exits · 1 timed out · 1 stopped'
  });
  assert.deepEqual(all.map(commandResult), [
    'Exit 1',
    'Exit 126',
    'Exit 0',
    'Timed out',
    'Stopped'
  ]);
});
test('commands that edit files stay with Undo, even after an error', () => {
  const failed = item('applied', { kind: 'command', code: 1, changed: ['map.ts'] });
  const passed = item('applied', { kind: 'command', code: 0, changed: ['notes.md'] });
  const pending = item('waiting', { kind: 'command' });
  const summary = changeSummary([workSet([failed, passed, pending], 'session')]);
  assert.deepEqual(summary.activity, []);
  assert.deepEqual(summary.visible[0].items, [failed, pending]);
  assert.deepEqual(summary.folded[0].items, [passed]);
  assert.equal(summary.label, '1 file changed · 1 command');
});

test('several delivered files stay visible, native previews never promise Undo', () => {
  const clip = item('applied', {
    kind: 'create',
    previewOnly: true,
    media: { type: 'video', revision: '1' },
    doc: { name: 'video', bytes: 18 }
  });
  const sound = item('applied', {
    kind: 'create',
    media: { type: 'audio', revision: '2' },
    doc: { name: 'audio', bytes: 78 }
  });
  const set = workSet([clip, sound], 'session');
  assert.equal(changeSummary([set]).visible[0].items.length, 2);
  assert.equal(changeGroups(set).completed, 1);
});
