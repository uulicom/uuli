import assert from 'node:assert/strict';
import { test } from 'node:test';
import { folderChoices, folderTree } from '../src/lib/chats/folder-tree.ts';

const folder = (id: string, parent_id: string | null, name = id) => ({
  id,
  name,
  parent_id,
  position: 0,
  created_at: '2026-01-01'
});
const tree = folderTree([
  folder('A', null),
  folder('B', 'A'),
  folder('C', 'B'),
  folder('D', null),
  folder('E', 'D', 'C')
]);

test('drilling shows only direct children and marks rows with another level', () => {
  const level = (id?: string) =>
    folderChoices(tree, undefined, id, '').rows.map(({ folder, drill }) => [folder.id, drill]);
  assert.deepEqual(level(), [
    ['A', true],
    ['D', true]
  ]);
  assert.deepEqual(level('A'), [['B', true]]);
  assert.deepEqual(level('B'), [['C', false]]);
});

test('search crosses branches, keeps sidebar order and disambiguates duplicate names', () => {
  const { rows } = folderChoices(tree, undefined, 'D', ' c ');
  assert.deepEqual(
    rows.map(({ folder, breadcrumb }) => [folder.id, breadcrumb]),
    [
      ['C', 'A / B'],
      ['E', 'D']
    ]
  );
  assert.equal(folderChoices(tree, undefined, 'D', 'missing').rows.length, 0);
});

test('a move excludes its entire subtree in search and hides dead-end chevrons', () => {
  const choices = (query: string) => folderChoices(tree, 'B', undefined, query).rows;
  assert.equal(choices('B').length, 0);
  assert.deepEqual(
    choices('C').map((row) => row.folder.id),
    ['E']
  );
  assert.equal(choices('')[0].drill, false);
});
