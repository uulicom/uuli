import assert from 'node:assert/strict';
import { test, mock } from 'node:test';
import * as system from '../src/os.ts';

const runAction = mock.fn(async (_program: string, _args: string[]) => ({ ok: true }));
mock.module('../src/os.ts', { exports: { ...system, os: 'linux' } });
mock.module('../src/actions/run.ts', { exports: { runAction } });
const { openBrowserFile } = await import('../src/actions/open.ts');

test('Linux opens only the unchanged saved draft through its default HTTPS handler', async () => {
  const file = '/tmp/Drafts/Hello #2.html';
  assert.equal(await openBrowserFile(file, () => false), false);
  assert.equal(await openBrowserFile(file + '.desktop', () => true), false);
  assert.equal(await openBrowserFile('file.html', () => true), false);
  assert.equal(runAction.mock.callCount(), 0);
  assert.equal(await openBrowserFile(file, () => true), true);
  const [program, args] = runAction.mock.calls[0].arguments;
  assert.equal(program, '/usr/bin/python3');
  assert.match(args[2], /get_default_for_uri_scheme\("https"\)/);
  assert.ok(!args[2].includes(file));
  assert.equal(args[3], 'file:///tmp/Drafts/Hello%20%232.html');
});
