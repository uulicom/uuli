// A scan with no home given refuses to run in a sandbox or under the eval, so neither can read
// the real Mac by omission. The sandbox's own refusal, outside the test runner, is proved in the
// core's sandbox test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { AccessChoice } from '@uuli/contract';
import { runScan } from '../src/index.ts';
import type { Scanner } from '../src/types.ts';
import { tempHome } from './helpers.ts';

const APPS_ONLY: AccessChoice = { sources: { apps: true }, folders: [] };

test('under node --test a scan with no home rejects naming opts.home, before any scanner runs', async () => {
  assert.ok(process.env.NODE_TEST_CONTEXT, 'this file runs under node --test');
  let called = false;
  const recording: Scanner = {
    kind: 'apps',
    label: 'Apps',
    reads: 'Test.',
    run: async () => {
      called = true;
      return [];
    }
  };
  await assert.rejects(
    runScan(APPS_ONLY, () => {}, { scanners: { apps: recording } }),
    /opts\.home/
  );
  assert.equal(called, false);
});

test('outside a sandbox, UULI_SCAN_HOME set and no home given also refuses', () => {
  // HOME points at a temp folder too, and the only scanner is a stand-in, so even a broken refusal
  // reads nothing real. The sandbox is off, so the refusal can come only from UULI_SCAN_HOME.
  const { home, cleanup } = tempHome();
  try {
    const scan = pathToFileURL(join(import.meta.dirname, '..', 'src', 'scan.ts')).href;
    const script = `
      import { runScan } from ${JSON.stringify(scan)};
      let called = false;
      const apps = { kind: 'apps', label: 'Apps', reads: 'Test.', run: async () => { called = true; return []; } };
      let message = null;
      try {
        await runScan(${JSON.stringify(APPS_ONLY)}, () => {}, { scanners: { apps } });
      } catch (err) {
        message = err.message;
      }
      const marked = !!process.env.NODE_TEST_CONTEXT || process.env.UULI_SANDBOX !== undefined;
      console.log(JSON.stringify({ message, called, marked }));
    `;
    const env: NodeJS.ProcessEnv = { ...process.env, UULI_SCAN_HOME: home, HOME: home };
    delete env.NODE_TEST_CONTEXT;
    delete env.UULI_SANDBOX;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      env,
      encoding: 'utf8',
      timeout: 30_000
    });
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout.trim().split('\n').at(-1) ?? '{}');
    assert.equal(out.marked, false);
    assert.match(out.message ?? '', /opts\.home/);
    assert.equal(out.called, false);
  } finally {
    cleanup();
  }
});
