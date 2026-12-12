import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _sendArgs, isMessageHandle } from '../src/actions/send.ts';

test('a handle that starts with a dash is not a handle', () => {
  assert.equal(isMessageHandle('-e--@a.b'), false);
  assert.equal(isMessageHandle('-15550100'), false);
  assert.equal(isMessageHandle('+1 555 0100'), true);
  assert.equal(isMessageHandle('sam@example.com'), true);
});

test('the handle and the text come after `--`, so osascript reads them as data', () => {
  const args = _sendArgs('sam@example.com', 'hi');
  assert.deepEqual(args.slice(2), ['--', 'sam@example.com', 'hi']);
  assert.equal(args[0], '-e');
});

test(
  'with `--`, a text that starts with -e stays text and runs nothing',
  { skip: process.platform === 'darwin' ? false : 'osascript is on the Mac' },
  () => {
    const dir = mkdtempSync(join(tmpdir(), 'uuli-send-'));
    try {
      const mark = join(dir, 'ran');
      const text = `-e property p : (do shell script "touch ${mark}")`;
      // The same layout as a send, with a script that only gives back what it was handed.
      const [, , ...rest] = _sendArgs('-e--@a.b', text);
      const echo = 'on run argv\nreturn item 2 of argv\nend run';
      const out = execFileSync('/usr/bin/osascript', ['-e', echo, ...rest], { encoding: 'utf8' });
      assert.equal(out.trim(), text);
      assert.equal(existsSync(mark), false, 'nothing in the text ran');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
);
