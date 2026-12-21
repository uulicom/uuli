import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { configureDev } from '../scripts/dev-profile.mjs';

const temp = mkdtempSync(join(tmpdir(), 'dev-profile-'));
after(() => rmSync(temp, { recursive: true, force: true }));
const support = join(temp, 'support');
const daily = join(support, 'Uuli Dev');
const fresh = join(temp, 'uuli-dev-test');
const installed = join(support, 'Uuli');
for (const path of [daily, fresh, installed]) mkdirSync(path, { recursive: true });

const launch = {
  UULI_APP: '1',
  UULI_NO_WATCH: '1',
  VITE_UULI_DESKTOP_DEV: 'daily',
  UULI_HOME: daily,
  UULI_PORT: '4610'
};

test(
  'Dev launches outlive the AI turn that opened them',
  { skip: process.platform !== 'darwin' },
  () => {
    const { scripts } = JSON.parse(
      readFileSync(new URL('../package.json', import.meta.url), 'utf8')
    );
    for (const command of ['dev:open', 'dev:fresh']) {
      const args = execFileSync(
        '/bin/sh',
        [
          '-c',
          `
      getconf() { test "$1" = DARWIN_USER_TEMP_DIR && echo "$HOME"; }
      open() { printf '%s\\n' "$@"; }
      ${scripts[command]}
    `
        ],
        { encoding: 'utf8', env: { HOME: temp, TMPDIR: join(temp, 'expired') } }
      );
      assert.ok(args.includes(`--env\nTMPDIR=${temp}\n`));
      assert.equal(args.includes('--fresh'), command === 'dev:fresh');
    }
  }
);

test('daily Dev and Fresh Start both enable monitoring in their own profiles', () => {
  const env = { ...launch };
  assert.deepEqual(configureDev(env, support, temp), { profile: 'daily', port: 4610 });
  assert.equal(env.UULI_NO_WATCH, '0');
  const scratch = {
    ...launch,
    VITE_UULI_DESKTOP_DEV: 'fresh',
    UULI_HOME: fresh,
    UULI_PORT: '4611'
  };
  assert.deepEqual(configureDev(scratch, support, temp), { profile: 'fresh', port: 4611 });
  assert.equal(scratch.UULI_NO_WATCH, '0');
});

test('a mismatched profile fails before monitoring can start', () => {
  for (const change of [
    { UULI_HOME: installed },
    { UULI_HOME: fresh },
    { UULI_PORT: '4611' },
    { UULI_APP: '0' },
    { VITE_UULI_DESKTOP_DEV: 'unknown' },
    { VITE_UULI_DESKTOP_DEV: 'fresh', UULI_PORT: '4611' },
    { VITE_UULI_DESKTOP_DEV: 'fresh', UULI_PORT: '4611', UULI_HOME: installed },
    { VITE_UULI_DESKTOP_DEV: 'fresh', UULI_HOME: fresh }
  ]) {
    const env = { ...launch, ...change };
    assert.throws(() => configureDev(env, support, temp));
    assert.equal(env.UULI_NO_WATCH, '1');
  }
});
