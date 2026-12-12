import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  deviceType,
  fishNames,
  focusModes,
  focusNames,
  keyboardMaestro,
  launchAgentName,
  launchAgents,
  parseDevices,
  raycastScripts,
  shellNames,
  shellSetup
} from '../src/scanners/machine.ts';
import { NOTABLE_CLIS, notableClis, npmGlobalNames } from '../src/scanners/cli-tools.ts';
import { monthRanges } from '../src/scanners/screenshots.ts';
import { NO_CHMOD_DENY, notMac, tempHome, writeBinaryPlist } from './helpers.ts';

let home: string;
let cleanup: () => void;

before(() => {
  ({ home, cleanup } = tempHome());
  mkdirSync(join(home, 'Library', 'LaunchAgents'), { recursive: true });
  for (const f of [
    'com.kilnapp.helper.plist',
    'homebrew.mxcl.postgresql@16.plist',
    'com.apple.x.plist'
  ])
    writeFileSync(join(home, 'Library', 'LaunchAgents', f), '');
  writeFileSync(
    join(home, '.zshrc'),
    [
      '# alias commented=nope',
      "alias gs='git status'",
      'alias -g L="| less"',
      'export KILN_TOKEN=abc123secret',
      'alias deploy="KEY=hunter2 ./ship"',
      'function mkcd() { mkdir -p "$1" && cd "$1"; }',
      'serve () {',
      '_private() {'
    ].join('\n')
  );
  mkdirSync(join(home, '.config', 'fish', 'functions'), { recursive: true });
  writeFileSync(
    join(home, '.config', 'fish', 'config.fish'),
    'alias ll "ls -la"\nabbr -a gco git checkout\n'
  );
  writeFileSync(join(home, '.config', 'fish', 'functions', 'glaze.fish'), 'function glaze\nend\n');
  mkdirSync(join(home, '.config', 'raycast', 'scripts'), { recursive: true });
  writeFileSync(join(home, '.config', 'raycast', 'scripts', 'open-kiln.sh'), '#!/bin/sh');
  const dnd = join(home, 'Library', 'DoNotDisturb', 'DB');
  mkdirSync(dnd, { recursive: true });
  writeFileSync(
    join(dnd, 'ModeConfigurations.json'),
    JSON.stringify({
      data: [
        { modeConfigurations: { a: { mode: { name: 'Studio' } }, b: { mode: { name: 'Sleep' } } } }
      ]
    })
  );
});

after(() => cleanup());

const PROFILER = JSON.stringify({
  SPBluetoothDataType: [
    {
      device_connected: [{ 'Kiln Mouse': { device_minorType: 'Mouse' } }],
      device_not_connected: [{ "Ana's AirPods Pro": { device_minorType: 'Headphones' } }]
    }
  ],
  SPUSBDataType: [
    {
      _name: 'USB31Bus',
      _items: [
        { _name: 'USB3.1 Hub', _items: [{ _name: 'Scarlett 2i2 USB' }] },
        { _name: 'Logitech BRIO' }
      ]
    }
  ],
  SPDisplaysDataType: [
    { spdisplays_ndrvs: [{ _name: 'Studio Display', _spdisplays_pixels: '5120 x 2880' }] }
  ]
});

test('parseDevices finds Bluetooth, USB and display devices, skipping hubs and buses', () => {
  const d = parseDevices(PROFILER);
  assert.deepEqual(
    d.map((x) => [x.name, x.type, x.via, x.connected, x.resolution]),
    [
      // The type is what the system reports, never read from the name.
      ['Kiln Mouse', 'mouse', 'bluetooth', true, undefined],
      ["Ana's AirPods Pro", 'headphones', 'bluetooth', false, undefined],
      ['Scarlett 2i2 USB', 'device', 'usb', true, undefined],
      ['Logitech BRIO', 'device', 'usb', true, undefined],
      ['Studio Display', 'display', 'display', true, '5120 x 2880']
    ]
  );
  assert.deepEqual(parseDevices('not json'), []);
  assert.equal(deviceType('Keyboard'), 'keyboard');
  assert.equal(deviceType(), 'device');
});

test('launch agents become app names; Apple agents are left out', async () => {
  assert.equal(launchAgentName('com.kilnapp.helper.plist'), 'kilnapp');
  assert.equal(launchAgentName('homebrew.mxcl.postgresql@16.plist'), 'postgresql');
  assert.equal(launchAgentName('com.apple.x.plist'), null);
  const names = await launchAgents(home);
  assert.ok(names.includes('kilnapp') && names.includes('postgresql'));
});

test('shell readers keep alias and function names, never values', async () => {
  const n = shellNames('alias a=1; alias b="x y"\nfunction c { }\nd() {}\n');
  assert.deepEqual(n, { aliases: ['a', 'b'], functions: ['c', 'd'] });
  const shells = await shellSetup(home);
  const zsh = shells.find((s) => s.shell === 'zsh');
  assert.deepEqual(zsh?.aliases, ['gs', 'L', 'deploy']);
  assert.deepEqual(zsh?.functions, ['mkcd', 'serve']);
  const all = JSON.stringify(shells);
  for (const secret of ['hunter2', 'abc123secret', 'git status', 'KILN_TOKEN'])
    assert.ok(!all.includes(secret), secret);
  assert.deepEqual(fishNames('alias ll "ls"\nabbr --add gp git push\nfunction f\n'), {
    aliases: ['ll', 'gp'],
    functions: ['f']
  });
  assert.deepEqual(
    shells.find((s) => s.shell === 'fish'),
    {
      shell: 'fish',
      aliases: ['ll', 'gco'],
      functions: ['glaze']
    }
  );
});

test('Keyboard Maestro groups and macro count, by name', { skip: notMac('plutil') }, async () => {
  const km = join(home, 'Library', 'Application Support', 'Keyboard Maestro');
  mkdirSync(km, { recursive: true });
  writeBinaryPlist(
    join(km, 'Keyboard Maestro Macros.plist'),
    '<dict><key>MacroGroups</key><array><dict><key>Name</key><string>Writing</string><key>Macros</key><array><dict/><dict/></array></dict><dict><key>Name</key><string>Kiln</string></dict></array></dict>'
  );
  assert.deepEqual(await keyboardMaestro(home), { groups: ['Writing', 'Kiln'], macros: 2 });
});

test('Raycast scripts and Focus modes, by name', async () => {
  assert.deepEqual(await raycastScripts(home), ['open-kiln']);
  assert.deepEqual(await focusModes(home), { names: ['Studio', 'Sleep'], denied: false });
  assert.deepEqual(focusNames('{}'), []);
});

test('a Focus store the system refuses says denied', { skip: NO_CHMOD_DENY }, async () => {
  chmodSync(join(home, 'Library', 'DoNotDisturb', 'DB', 'ModeConfigurations.json'), 0o000);
  assert.deepEqual(await focusModes(home), { names: [], denied: true });
});

test('notableClis finds allowlisted names only; npm globals by name', async () => {
  const bin = join(home, 'bin');
  mkdirSync(bin);
  for (const n of ['ffmpeg', 'claude', 'my-private-script']) writeFileSync(join(bin, n), '');
  assert.deepEqual(await notableClis([bin, join(home, 'missing')]), ['ffmpeg', 'claude']);
  assert.ok(NOTABLE_CLIS.length >= 140);
  assert.deepEqual(
    npmGlobalNames('{"dependencies":{"npm":{},"corepack":{},"typescript":{},"@kiln/cli":{}}}'),
    ['typescript', '@kiln/cli']
  );
  assert.deepEqual(npmGlobalNames('oops'), []);
});

test("monthRanges gives 24 of the user's months, newest first, from their own midnight", () => {
  const m = monthRanges(new Date(2026, 2, 15, 12));
  // [label, start, end], each bound as the UTC instant, to the second, Spotlight's $time.iso reads.
  const read = ([label, start, end]: [string, string, string]) => {
    assert.match(start, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    assert.match(end, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    return [label, Date.parse(start), Date.parse(end)];
  };
  assert.equal(m.length, 24);
  assert.deepEqual(read(m[0]), [
    '2026-03',
    new Date(2026, 2, 1).getTime(),
    new Date(2026, 3, 1).getTime()
  ]);
  assert.deepEqual(read(m[3]), [
    '2025-12',
    new Date(2025, 11, 1).getTime(),
    new Date(2026, 0, 1).getTime()
  ]);
});
