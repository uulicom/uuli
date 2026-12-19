import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  accountFullName,
  addToCalendar,
  available,
  chooseProjectFolder,
  deleteSecret,
  filesInUse,
  frontApp,
  frontWindowTitle,
  isUnavailable,
  lockedFiles,
  macClipboardEnv,
  openApp,
  openAppArgs,
  os,
  pasteInto,
  readSecret,
  run,
  saveSecret,
  showInFolder,
  speakToFile,
  systemVoices,
  trashFiles,
  unavailable,
  type FeatureId,
  type Os
} from '../src/index.ts';
import { runAction } from '../src/actions/run.ts';

const SYSTEMS: Os[] = ['darwin', 'win32', 'linux'];
const secret = { service: 'ai.uuli.test', account: 'nobody' };

// Every action but opening an item, by the feature row that gates it.
const ACTIONS: [FeatureId, string, () => Promise<unknown>][] = [
  ['account-name', 'accountFullName', () => accountFullName()],
  ['organize-trash', 'trashFiles', () => trashFiles(['a'])],
  ['organize-in-use', 'filesInUse', () => filesInUse(['a'])],
  ['organize-in-use', 'lockedFiles', () => lockedFiles(['a'])],
  ['watch-front-app', 'frontApp', () => frontApp()],
  ['watch-window-titles', 'frontWindowTitle', () => frontWindowTitle({ allowedOnWindows: true })],
  ['choose-folder', 'chooseProjectFolder', chooseProjectFolder],
  ['show-in-folder', 'showInFolder', () => showInFolder('a')],
  ['open-app', 'openApp', () => openApp('com.example.app')],
  ['add-to-calendar', 'addToCalendar', () => addToCalendar('a.ics')],
  ['panel-paste', 'pasteInto', () => pasteInto('com.example.app', 'hi')],
  ['secrets', 'readSecret', () => readSecret(secret)],
  ['secrets', 'saveSecret', () => saveSecret({ ...secret, label: 'test' }, 'x')],
  ['secrets', 'deleteSecret', () => deleteSecret(secret)],
  ['system-voice', 'systemVoices', () => systemVoices()],
  [
    'system-voice',
    'speakToFile',
    () => speakToFile({ voice: 'v', textFile: 'a.txt', wavFile: 'a.wav' })
  ]
];

test(
  'off the Mac every action whose feature is off answers unavailable with its reason, and runs nothing',
  { skip: os === 'darwin' ? 'these actions run on the Mac' : false },
  async () => {
    const off = {
      unavailable: true,
      reason: `Not available on ${os === 'win32' ? 'Windows' : 'Linux'} yet`
    };
    const offHere = ACTIONS.filter(([feature]) => !available(feature));
    // Linux has none of them yet; a Windows run checks those still waiting for their port.
    if (os === 'linux') assert.equal(offHere.length, ACTIONS.length);
    for (const [, name, call] of offHere) assert.deepEqual(await call(), off, name);
  }
);

test(
  'on Windows the core never pastes: the shell does, so pasteInto answers failed and starts nothing',
  { skip: os === 'win32' ? false : 'Windows only' },
  async () => {
    // `run` reports each program it refuses to start; the Mac's /usr/bin/pbpaste would be one.
    const warned: unknown[] = [];
    const warn = console.warn;
    console.warn = (...args: unknown[]) => void warned.push(args);
    try {
      assert.equal(await pasteInto('notepad.exe', 'hi'), 'failed');
    } finally {
      console.warn = warn;
    }
    assert.deepEqual(warned, []);
  }
);

test('opening a file or link works on every system', () => {
  for (const system of SYSTEMS) assert.equal(unavailable('open-item', system), null, system);
});

test('unavailable is null where a feature works and gives the reason where it does not', () => {
  assert.equal(unavailable('people', 'darwin'), null);
  assert.deepEqual(unavailable('people', 'win32'), {
    unavailable: true,
    reason: 'Not available on Windows yet'
  });
  assert.deepEqual(unavailable('people', 'linux'), {
    unavailable: true,
    reason: 'Not available on Linux yet'
  });
});

test('isUnavailable knows an unavailable answer from every other answer', () => {
  assert.equal(isUnavailable({ unavailable: true, reason: 'Not available on Windows yet' }), true);
  for (const other of [null, undefined, false, '', 'x', [], { ok: false }, { unavailable: false }])
    assert.equal(isUnavailable(other), false, JSON.stringify(other));
});

// A child that says which signal stopped it, in a file: execFile closes the child's output before
// it sends the signal, so a word written to stdout after SIGTERM is never read. Windows has no
// signals: there a timed-out child is ended the same way whichever is asked for, so the difference
// exists only on macOS and Linux.
const saysSigterm = (file: string) => [
  '-e',
  `process.on('SIGTERM', () => { require('node:fs').writeFileSync(${JSON.stringify(file)}, 'term'); process.exit(0); }); setInterval(() => {}, 1000);`
];

test(
  'an action stops a command past its time limit with SIGTERM, as execFile did; run uses SIGKILL',
  { skip: os === 'win32' ? 'Windows has no signals' : false },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'uuli-signal-'));
    try {
      const asAction = join(dir, 'action');
      await runAction(process.execPath, saysSigterm(asAction), { timeoutMs: 1_000 });
      assert.equal(readFileSync(asAction, 'utf8'), 'term');
      const plain = join(dir, 'plain');
      const r = await run(process.execPath, saysSigterm(plain), { timeoutMs: 1_000 });
      assert.equal(existsSync(plain), false, 'SIGKILL leaves the child no time to say so');
      assert.equal(r.timedOut, true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
);

test('an app is opened only by a plain bundle id, and a link only as a scheme address', () => {
  assert.deepEqual(openAppArgs('com.example.app'), ['-b', 'com.example.app']);
  assert.deepEqual(openAppArgs('com.example.app', 'imessage://%2B15550100'), [
    '-b',
    'com.example.app',
    'imessage://%2B15550100'
  ]);
  // Never a switch, a path or two arguments in one.
  assert.equal(openAppArgs('-a'), null);
  assert.equal(openAppArgs('com.example.app --args x'), null);
  assert.equal(openAppArgs('com.example.app', '--args'), null);
  assert.equal(openAppArgs('com.example.app', '/Applications/Other.app'), null);
  assert.equal(openAppArgs('com.example.app', 'imessage://a b'), null);
});

test('clipboard processes always use UTF-8 without changing the parent locale', () => {
  for (const parent of [{}, { LANG: 'C', LC_CTYPE: 'C', LC_ALL: 'C', HOME: '/example' }]) {
    const original = { ...parent };
    const env = macClipboardEnv(parent);
    for (const key of ['LANG', 'LC_CTYPE', 'LC_ALL']) assert.equal(env[key], 'en_US.UTF-8');
    assert.equal(env.HOME, parent.HOME);
    assert.deepEqual(parent, original);
  }
});

test('the app launcher passes the selected installed copy and local item separately', async () => {
  const { launchArgs } = await import('../src/actions/open.ts');
  const app = {
    name: 'Orchard Studio',
    path: '/Volumes/Work/Orchard Studio.app',
    bundle: 'example.studio',
    version: '1',
    accepts: true
  };
  assert.deepEqual(launchArgs(app), [app.path]);
  assert.deepEqual(launchArgs(app, '/tmp/My page.html'), ['-a', app.path, '/tmp/My page.html']);
  assert.deepEqual(
    launchArgs({ ...app, path: '/System/Library/CoreServices/Finder.app' }, '/tmp/Project'),
    ['-R', '/tmp/Project']
  );
  assert.equal(launchArgs({ ...app, accepts: false }, '/tmp/My page.html'), null);
  assert.equal(launchArgs({ ...app, path: '--args' }), null);
  assert.equal(launchArgs(app, '--args'), null);
  assert.equal(launchArgs(app, 'https://example.com'), null);
});
