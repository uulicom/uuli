import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  symlinkSync,
  writeFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { DEV_RESET_EXIT, requestDevReset } from '../../core/src/lib/server/dev-reset.ts';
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

test('a confirmed Dev restart clears only that profile before collection can start', () => {
  const root = mkdtempSync(join(temp, 'case-'));
  const home = join(root, 'Uuli Dev');
  const prod = join(root, 'Uuli');
  const env = { ...launch, UULI_HOME: home, UULI_PREVIOUS_EXIT: String(DEV_RESET_EXIT) };
  mkdirSync(prod);
  writeFileSync(join(prod, 'original'), 'keep');
  const state = [
    'db',
    'postgres',
    'changes',
    'connections',
    'scans',
    'organize',
    'voice',
    'debug',
    'faces',
    'ics'
  ];
  for (const name of state) {
    mkdirSync(join(home, name), { recursive: true });
    writeFileSync(join(home, name, 'prior'), 'old');
  }
  symlinkSync(prod, join(home, 'chat-media'), 'dir');
  writeFileSync(join(home, 'pill.json'), 'old');
  writeFileSync(join(home, 'runtime.lock'), 'keep');
  writeFileSync(join(home, 'runtime.sock'), 'keep');
  // Neither a previous exit code by itself nor a marker on a normal start is enough.
  configureDev({ ...env }, root, temp);
  assert.ok(existsSync(join(home, 'db', 'prior')));
  requestDevReset(home);
  configureDev({ ...launch, UULI_HOME: home }, root, temp);
  assert.ok(existsSync(join(home, 'db', 'prior')));
  requestDevReset(home);
  assert.throws(() => requestDevReset(home));
  configureDev(env, root, temp);
  for (const name of [...state, 'chat-media', 'pill.json'])
    assert.equal(existsSync(join(home, name)), false);
  for (const name of ['runtime.lock', 'runtime.sock'])
    assert.equal(readFileSync(join(home, name), 'utf8'), 'keep');
  assert.equal(readFileSync(join(prod, 'original'), 'utf8'), 'keep');
  mkdirSync(join(home, 'db'));
  configureDev({ ...env, UULI_NO_WATCH: '1' }, root, temp);
  assert.ok(existsSync(join(home, 'db')));
});

test('a reset cannot target the installed profile, a nested directory or a link to either', () => {
  const root = mkdtempSync(join(temp, 'protected-'));
  const prod = join(root, 'Uuli');
  const link = join(root, 'Uuli Dev');
  const nested = join(root, 'uuli-dev-test', 'nested');
  mkdirSync(join(prod, 'db'), { recursive: true });
  mkdirSync(join(nested, 'db'), { recursive: true });
  symlinkSync(prod, link, 'dir');
  requestDevReset(prod);
  requestDevReset(nested);
  for (const path of [prod, link, nested]) {
    const env = { ...launch, UULI_HOME: path, UULI_PREVIOUS_EXIT: String(DEV_RESET_EXIT) };
    if (path === nested) Object.assign(env, { VITE_UULI_DESKTOP_DEV: 'fresh', UULI_PORT: '4611' });
    assert.throws(() => configureDev(env, root, root));
    assert.equal(env.UULI_NO_WATCH, '1');
    assert.ok(existsSync(join(path, 'db')));
  }
});
