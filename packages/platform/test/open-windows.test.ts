import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { wide } from '../src/actions/win32.ts';

const file = String.raw`C:\Users\Ana\Uuli Drafts\tide, #2.pdf`;
const browser = String.raw`C:\Browser App\browser.exe`;
const api = {
  initialize: () => 0,
  uninitialize: mock.fn(),
  execute: mock.fn(() => 33),
  item: mock.fn((path: string) => path),
  free: mock.fn(),
  select: mock.fn(() => 0),
  association: (_flags: number, _type: number, _scheme: string, _verb: string, buf: Buffer) => {
    buf.write(browser, 'utf16le');
    return 0;
  }
};

mock.module('../src/actions/win32.ts', { exports: { bindings: () => async () => api, wide } });
const { fileAction } = await import('../src/actions/open-windows.ts');

test('open passes an exact path to the visible shell and handles missing associations', async () => {
  assert.equal(await fileAction(file, 'open'), true);
  assert.deepEqual(api.execute.mock.calls.at(-1)?.arguments, [null, 'open', file, null, null, 1]);
  api.execute.mock.mockImplementationOnce(() => 31);
  assert.equal(await fileAction(file, 'open'), false);
});

test('show selects one shell item without opening the file', async () => {
  const opened = api.execute.mock.callCount();
  assert.equal(await fileAction(file, 'select'), true);
  assert.deepEqual(api.select.mock.calls.at(-1)?.arguments, [file, 0, null, 0]);
  assert.deepEqual(api.free.mock.calls.at(-1)?.arguments, [file]);
  assert.equal(api.execute.mock.callCount(), opened);
});

test('browser gets an encoded file URL only if the saved revision still matches', async () => {
  const opened = api.execute.mock.callCount();
  assert.equal(await fileAction(file, 'browser', () => false), false);
  assert.equal(api.execute.mock.callCount(), opened);
  assert.equal(await fileAction(file, 'browser', () => true), true);
  assert.deepEqual(api.execute.mock.calls.at(-1)?.arguments, [
    null,
    'open',
    browser,
    'file:///C:/Users/Ana/Uuli%20Drafts/tide,%20%232.pdf',
    null,
    1
  ]);
});
