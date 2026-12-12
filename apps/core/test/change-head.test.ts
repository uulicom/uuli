// The heading of "What this answer changed" counts what is done beside what waits, so a card with
// one change done never says nothing changed. Every file name here is invented.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { changeHead } from '../src/lib/chats/change-head.ts';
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

test('one done and one waiting says both, never that nothing changed', () => {
  assert.equal(
    changeHead([item('applied'), item('waiting')], 0),
    '1 changed, 1 waiting for your Apply'
  );
  assert.equal(
    changeHead([item('waiting'), item('waiting')], 0),
    'Ready for your Apply: nothing on disk has changed yet'
  );
  assert.equal(changeHead([item('applied')], 0), 'What Uuli changed');
  assert.equal(
    changeHead([item('waiting', { folder: '/Users/x/Invoices' })], 1),
    'Waiting for your Yes: nothing on disk has changed yet'
  );
  assert.equal(
    changeHead([item('applied'), item('waiting', { folder: '/Users/x/Invoices' })], 1),
    '1 changed, 1 folder waiting for your Yes'
  );
  // A command that changed nothing is not counted as a change.
  assert.equal(
    changeHead([item('applied', { kind: 'command' }), item('waiting')], 0),
    'Ready for your Apply: nothing on disk has changed yet'
  );
});
