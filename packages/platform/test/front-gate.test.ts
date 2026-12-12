// On Windows the front window's title is read only with the person's yes ("Note window
// titles"). The system is set to Windows and the Windows reader is swapped for one that counts
// its reads, so this runs on every system and fails if `front.ts` reads without the yes.
import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import * as system from '../src/os.ts';

const TITLE = 'A fictional plan.txt - Notepad';
let reads = 0;
mock.module('../src/os.ts', { exports: { ...system, os: 'win32' } });
mock.module('../src/actions/front-windows.ts', {
  exports: {
    frontApp: async () => 'Notepad',
    frontWindowTitle: async () => {
      reads += 1;
      return TITLE;
    }
  }
});
const { frontWindowTitle } = await import('../src/actions/front.ts');

test("on Windows the window title is never read without the person's yes", async () => {
  reads = 0;
  assert.equal(await frontWindowTitle({ allowedOnWindows: false }), null);
  assert.equal(reads, 0);
});

test('on Windows with the yes, the window title is read and given back', async () => {
  reads = 0;
  assert.equal(await frontWindowTitle({ allowedOnWindows: true }), TITLE);
  assert.equal(reads, 1);
});
