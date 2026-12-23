import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ordinaryWindowsPath } from '../src/lib/server/live/scope.ts';

test('project files use ordinary drive paths and unambiguous Windows names', () => {
  for (const path of ['C:\\Users\\Example\\Some notes\\café.txt', 'D:/Work/Console/notes.md']) {
    assert.equal(ordinaryWindowsPath(path), true, path);
  }
  for (const path of [
    '\\\\server\\share\\a',
    '\\\\?\\C:\\notes.txt',
    'C:relative.txt',
    'C:\\notes\\aux.txt',
    'C:\\notes\\COM1',
    'C:\\notes\\NUL',
    'C:\\notes\\lpt².text',
    'C:\\notes\\plan.txt:other',
    'D:\\notes\\name. ',
    'D:\\notes\\name.'
  ])
    assert.equal(ordinaryWindowsPath(path), false, path);
});
