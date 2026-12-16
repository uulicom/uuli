// The heading of "What this answer changed" counts what is done beside what waits, so a card with
// one change done never says nothing changed. Every file name here is invented.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  changeCard,
  changeGroups,
  discardLabel,
  proposedAction
} from '../src/lib/chats/change-head.ts';
import type { WorkItem } from '../src/lib/chats/work.svelte.ts';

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
