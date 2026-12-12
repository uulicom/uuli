// The Windows account name gives '' when Windows cannot be asked, as the Mac's does, and never
// throws: Organize awaits it without a catch. The system call is swapped for one that fails, so
// this runs on every system.
import { mock, test } from 'node:test';
import assert from 'node:assert/strict';

let failure: 'load' | 'call' = 'load';
mock.module('../src/actions/win32.ts', {
  exports: {
    bindings: () => async () => {
      if (failure === 'load') throw new Error('Failed to load shared library');
      return {
        GetUserNameExW: () => {
          throw new Error('the call failed');
        }
      };
    }
  }
});
const { accountFullName } = await import('../src/actions/account-windows.ts');

test("the account's name is '' when Windows' library cannot be loaded", async () => {
  failure = 'load';
  assert.equal(await accountFullName(), '');
});

test("the account's name is '' when the call to Windows fails", async () => {
  failure = 'call';
  assert.equal(await accountFullName(), '');
});
