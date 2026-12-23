// The Windows system reader, driven with a made-up PowerShell answer and a temp home
// folder, so it runs on any system. Every name here is invented.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RawItem } from '@uuli/contract';
import { userFolder } from '@uuli/platform';
import {
  modelName,
  powershellNames,
  powershellSetup,
  windowsSystemItems
} from '../src/scanners/windows/system.ts';
import { ScanSkipped } from '../src/types.ts';
import { cloudCheckFails, ctxFor, tempHome } from './helpers.ts';

let home: string;
let cleanup: () => void;
let items: RawItem[];

before(async () => {
  ({ home, cleanup } = tempHome());
  const docs = join(home, 'Docs');
  mkdirSync(join(docs, 'PowerShell'), { recursive: true });
  writeFileSync(
    join(docs, 'PowerShell', 'Microsoft.PowerShell_profile.ps1'),
    [
      '# my setup',
      'Set-Alias -Name ll -Value Get-ChildItem',
      'Set-Alias -Option AllScope gs Get-GitStatus',
      'New-Alias tok "secret-token-value"',
      '<#',
      'function Hidden { }',
      '#>',
      'function global:Deploy-Site { param($x) }',
      'function _private { }'
    ].join('\r\n')
  );
  const roam = join(home, 'AppData', 'Roaming', 'Microsoft');
  const taskbar = join(roam, 'Internet Explorer', 'Quick Launch', 'User Pinned', 'TaskBar');
  const startup = join(roam, 'Windows', 'Start Menu', 'Programs', 'Startup');
  mkdirSync(taskbar, { recursive: true });
  mkdirSync(startup, { recursive: true });
  writeFileSync(join(taskbar, 'Quillnote.lnk'), '');
  writeFileSync(join(startup, 'Harbor Sync.lnk'), '');
  items = await windowsSystemItems(ctxFor(home, []), async () => ({
    manufacturer: 'Contoso, Inc.',
    model: 'Ridge 14',
    memory: 32 * 2 ** 30,
    os: 'Microsoft Windows 11 Pro',
    build: '26200',
    locale: 'en-NZ',
    documents: docs,
    bluetooth: [
      { name: 'Tidewater Buds', present: true },
      { name: 'Orbit Keys Keyboard', present: false }
    ],
    usb: ['Lumen Webcam', 'Lumen Webcam'],
    displays: ['Fabrikam 27Q'],
    run: ['Quillnote Helper', '']
  }));
});

after(() => cleanup());

const one = (kind: string) => items.find((i) => i.kind === kind);

test('hardware, Windows version and locale, in the Mac item kinds', () => {
  assert.equal(one('hardware')?.label, 'Contoso Ridge 14');
  assert.equal(one('hardware')?.facts?.memory, '32 GB');
  assert.equal(one('os')?.text, 'This computer runs Windows 11 Pro (build 26200).');
  assert.equal(one('locale')?.label, 'en-NZ');
});

test('a maker placeholder never becomes the model name', () => {
  assert.equal(modelName('To Be Filled By O.E.M.', 'System Product Name'), null);
  assert.equal(modelName('Contoso', 'Contoso Ridge 14'), 'Contoso Ridge 14');
});

test('devices: Bluetooth paired or connected, USB once, displays by name', () => {
  const devices = items.filter((i) => i.kind === 'device').map((i) => i.text);
  assert.deepEqual(devices, [
    // Windows reports no device type: the name is given, never read for one.
    'Connected over Bluetooth: Tidewater Buds (device).',
    'Paired over Bluetooth: Orbit Keys Keyboard (device).',
    'Plugged in over USB: Lumen Webcam (device).',
    'Uses a display, Fabrikam 27Q.'
  ]);
});

test('sign-in items from the Run keys and the Startup folder, taskbar pins by name', () => {
  const login = items.filter((i) => i.kind === 'login-item').map((i) => i.label);
  assert.deepEqual(login, ['Quillnote Helper', 'Harbor Sync']);
  assert.equal(one('dock')?.text, 'The taskbar holds 1 pinned apps: Quillnote.');
});

test('PowerShell profile aliases and functions by name, never values or commented code', () => {
  assert.deepEqual(powershellNames('sal -Scope Global x Get-Thing'), {
    aliases: ['x'],
    functions: []
  });
  const shell = one('shell');
  assert.equal(shell?.key, 'powershell');
  assert.deepEqual(shell?.facts, { aliases: 3, functions: 1 });
  assert.match(String(shell?.text), /ll, gs, tok, Deploy-Site/);
  assert.doesNotMatch(String(shell?.text), /secret|Get-ChildItem|Hidden|_private/);
});

test('no PowerShell answer skips the scanner with the reason', async () => {
  await assert.rejects(
    windowsSystemItems(ctxFor(home, []), async () => null),
    (err) => err instanceof ScanSkipped && /PowerShell/.test(err.message)
  );
});

test('the Desktop is counted where Windows keeps it, only when it was picked', async () => {
  const desktop = await userFolder('desktop', { home });
  mkdirSync(desktop, { recursive: true });
  writeFileSync(join(desktop, 'Plans.txt'), '');
  writeFileSync(join(desktop, 'Harbor Sync.lnk'), '');
  writeFileSync(join(desktop, '.hidden'), '');
  const read = async () => ({ os: 'Microsoft Windows 11 Pro' });
  const picked = await windowsSystemItems(ctxFor(home, [desktop]), read);
  assert.equal(picked.find((i) => i.kind === 'desktop')?.text, 'The Desktop holds 2 items.');
  const notPicked = await windowsSystemItems(ctxFor(home, []), read);
  assert.equal(
    notPicked.find((i) => i.kind === 'desktop'),
    undefined
  );
});

test(
  'a redirected Documents folder is left alone unless chosen',
  { skip: process.platform !== 'win32' },
  async () => {
    let probes = 0;
    const dir = join(home, '..', 'redirected-fixture');
    const mock = async () => ({
      manufacturer: 'Virtual',
      model: 'Ridge',
      documents: dir,
      os: 'Windows',
      build: '1',
      locale: 'en',
      run: [],
      bluetooth: [],
      usb: [],
      displays: []
    });
    await windowsSystemItems(ctxFor(home, []), mock, async () => {
      probes++;
      return new Set();
    });
    assert.equal(probes, 0);
  }
);

test('a PowerShell profile kept only in the cloud is never opened and is counted', async () => {
  const profile = join(home, 'Docs', 'PowerShell', 'Microsoft.PowerShell_profile.ps1');
  const online = async (paths: string[]) => new Set(paths.filter((p) => p === profile));
  const setup = await powershellSetup(join(home, 'Docs'), online);
  assert.deepEqual(setup, { aliases: [], functions: [], skipped: 1, checkFailed: false });
  const logged: string[] = [];
  const ctx = { ...ctxFor(home, []), log: (m: string) => logged.push(m) };
  const out = await windowsSystemItems(
    ctx,
    async () => ({ os: 'Microsoft Windows 11 Pro', documents: join(home, 'Docs') }),
    online
  );
  assert.equal(
    out.find((i) => i.kind === 'shell'),
    undefined
  );
  assert.deepEqual(logged, ['1 PowerShell profiles kept only in the cloud were not read']);
});

test('when the cloud check fails, no profile is opened, the log says the check failed, and the rest of the system is read', async () => {
  const setup = await powershellSetup(join(home, 'Docs'), cloudCheckFails);
  assert.deepEqual(setup, { aliases: [], functions: [], skipped: 4, checkFailed: true });
  const logged: string[] = [];
  const out = await windowsSystemItems(
    { ...ctxFor(home, []), log: (m: string) => logged.push(m) },
    async () => ({ os: 'Microsoft Windows 11 Pro', documents: join(home, 'Docs') }),
    cloudCheckFails
  );
  assert.deepEqual(logged, [
    'Could not check which PowerShell profiles are kept only in the cloud, so 4 were not read'
  ]);
  assert.ok(
    out.some((i) => i.kind === 'os'),
    'the Windows version is still read'
  );
  assert.equal(
    out.find((i) => i.kind === 'shell'),
    undefined
  );
});
