import { test } from 'node:test';
import assert from 'node:assert/strict';
import { csvBlocks, validCsv } from '../src/lib/chats/csv.ts';

test('CSV extraction requires a complete block with safe rectangular rows', () => {
  const rows = 'a,b\n"line 1,\nline ""2""",-1.2';
  assert.deepEqual(csvBlocks('~~~csv\n' + rows + '\n~~~'), [rows + '\n']);
  assert.deepEqual(csvBlocks('~~~csv\n' + rows), []);
  assert.deepEqual(csvBlocks('~~~txt\n' + rows + '\n~~~'), []);
  for (const bad of ['a,b\nc', 'a,b\n"unterminated,d', 'a,b\n"  =1",c', 'a,b\n@x,2', 'a,b\n-1+2,c'])
    assert.ok(!validCsv(bad));
});
