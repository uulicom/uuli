// The Windows apps reader, driven with a made-up PowerShell answer and a temp home
// folder, so it runs on any system. Every name here is invented.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RawItem } from '@uuli/contract';
import {
  parseAppsData,
  parseUse,
  rot13,
  sameAppKey,
  windowsAppItems,
  type UseEntry
} from '../src/scanners/windows/apps.ts';
import { ScanSkipped } from '../src/types.ts';
import { ctxFor, tempHome } from './helpers.ts';

const NOW = new Date('2026-11-20T12:00:00Z');
const FILETIME_EPOCH_MS = 11_644_473_600_000;

/** A UserAssist value as Windows writes it: 72 bytes, run count at 4, last run at 60. */
function use(id: string, runs: number, last: Date | null): UseEntry {
  const data = Buffer.alloc(72);
  data.writeUInt32LE(runs, 4);
  if (last) data.writeBigUInt64LE(BigInt(last.getTime() + FILETIME_EPOCH_MS) * 10_000n, 60);
  return { name: rot13(id), data: data.toString('base64') };
}

const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000);

const ANSWER = {
  start: [
    { name: 'Quillnote', id: 'Fabrikam.Quillnote_8wekyb3d8bbwe!App' },
    { name: 'Lumen Code', id: '{6D809377-6AF0-444B-8957-A3773F02200E}\\Lumen\\lumen.exe' },
    { name: 'Orbit Sketch', id: 'OrbitSketch' },
    { name: 'Lumen Code Website', id: 'https://lumen.example/' },
    { name: 'Lumen Code Manual', id: '{6D809377-6AF0-444B-8957-A3773F02200E}\\Lumen\\manual.chm' },
    { name: 'Uninstall Orbit Sketch', id: 'OrbitSketchUninstall' },
    { name: 'Starfall Valley', id: 'steam://rungameid/990001' }
  ],
  installed: [
    {
      name: 'Contoso Lumen Code (User)',
      publisher: 'Contoso Ltd',
      date: '20250314',
      system: 0,
      parent: '',
      release: ''
    },
    {
      name: 'Hidden Engine Part',
      publisher: 'Contoso',
      date: '',
      system: 1,
      parent: '',
      release: ''
    },
    {
      name: 'Patch for Lumen',
      publisher: 'Contoso',
      date: '',
      system: 0,
      parent: 'Lumen',
      release: 'Update'
    },
    {
      name: 'Contoso C++ Redistributable (x64)',
      publisher: 'Contoso',
      date: '',
      system: 0,
      parent: '',
      release: ''
    },
    {
      name: 'Tidewater CLI',
      publisher: 'Tidewater',
      date: '20240102',
      system: 0,
      parent: '',
      release: ''
    }
  ],
  used: [
    use('{6D809377-6AF0-444B-8957-A3773F02200E}\\Lumen\\lumen.exe', 40, daysAgo(1)),
    use('{9E3995AB-1F9C-4F13-B827-48B24B6C7174}\\TaskBar\\Lumen Code.lnk', 2, daysAgo(3)),
    use('Fabrikam.Quillnote_8wekyb3d8bbwe!App', 0, daysAgo(10)),
    use('OrbitSketch', 5, daysAgo(400)),
    use('C:\\Tools\\unknown.exe', 99, daysAgo(1))
  ]
};

let home: string;
let cleanup: () => void;
let items: RawItem[];
const app = (label: string) => items.find((i) => i.kind === 'app' && i.label === label);

before(async () => {
  ({ home, cleanup } = tempHome());
  const roaming = join(home, 'AppData', 'Roaming');
  const code = join(roaming, 'Code', 'User', 'globalStorage');
  mkdirSync(code, { recursive: true });
  writeFileSync(
    join(code, 'storage.json'),
    JSON.stringify({ backupWorkspaces: { folders: [{ folderUri: 'file:///c%3A/work/harbor' }] } })
  );
  const recent = join(roaming, 'Microsoft', 'Windows', 'Recent');
  mkdirSync(recent, { recursive: true });
  for (const [name, age] of [
    ['Budget draft.xlsx.lnk', 5],
    ['Trip notes.docx.lnk', 1],
    ['Projects.lnk', 0]
  ] as const) {
    writeFileSync(join(recent, name), '');
    utimesSync(join(recent, name), daysAgo(age), daysAgo(age));
  }
  items = await windowsAppItems(ctxFor(home, [], NOW), async () => ANSWER);
});

after(() => cleanup());

test('rot13 turns UserAssist names back into ids, leaving digits and marks alone', () => {
  assert.equal(rot13('{1NP14R77}\\Yhzra\\yhzra.rkr'), '{1AC14E77}\\Lumen\\lumen.exe');
  assert.equal(rot13(rot13('Starfall Valley 2!')), 'Starfall Valley 2!');
});

test('a UserAssist value gives its run count and last run', () => {
  const parsed = parseUse(use('OrbitSketch', 7, daysAgo(2)));
  assert.deepEqual(parsed, { id: 'OrbitSketch', runs: 7, last: daysAgo(2) });
  assert.equal(parseUse(use('Never', 0, null))?.last, null);
  assert.equal(parseUse({ name: 'Short', data: Buffer.alloc(16).toString('base64') }), null);
});

test('Start menu apps are kept; web links, help files and uninstallers are not', () => {
  const labels = items.filter((i) => i.kind === 'app').map((i) => i.label);
  for (const name of ['Quillnote', 'Lumen Code', 'Orbit Sketch', 'Starfall Valley'])
    assert.ok(labels.includes(name), name);
  for (const name of ['Lumen Code Website', 'Lumen Code Manual', 'Uninstall Orbit Sketch'])
    assert.ok(!labels.includes(name), name);
});

test('launches add up by app id and by shortcut name, newest run wins', () => {
  const lumen = app('Lumen Code');
  assert.equal(lumen?.facts?.uses, 42);
  assert.equal(lumen?.facts?.lastUsed, '2026-11-19');
  assert.equal(lumen?.weight, 42);
  assert.equal(lumen?.text, 'Lumen Code: opened 42 times, last on 2026-11-19.');
  assert.equal(lumen?.facts?.unused, false);
});

test('an uninstall entry gives its app a publisher and install date, matched past the vendor', () => {
  assert.equal(sameAppKey('Contoso Lumen Code (User)', 'Contoso Ltd'), 'lumen code');
  const lumen = app('Lumen Code');
  assert.equal(lumen?.facts?.publisher, 'Contoso Ltd');
  assert.equal(lumen?.facts?.installed, '2025-03-14');
  assert.equal(app('Contoso Lumen Code (User)'), undefined);
});

test('a program outside the Start menu is an app; parts, updates and runtimes are not', () => {
  const cli = app('Tidewater CLI');
  assert.equal(cli?.facts?.installed, '2024-01-02');
  assert.equal(
    cli?.text,
    'Tidewater CLI is installed but Windows has no record of it being opened.'
  );
  for (const name of ['Hidden Engine Part', 'Patch for Lumen', 'Contoso C++ Redistributable (x64)'])
    assert.equal(app(name), undefined, name);
});

test('a Store app with a last run but no run count is in use and weighs one', () => {
  const q = app('Quillnote');
  assert.equal(q?.facts?.unused, false);
  assert.equal(q?.weight, 1);
  assert.equal(q?.text, 'Quillnote: last opened on 2026-11-10.');
});

test('an app last opened over six months ago is unused', () => {
  const orbit = app('Orbit Sketch');
  assert.equal(orbit?.facts?.unused, true);
  assert.match(String(orbit?.text), /is installed but was last opened on 2025-/);
});

test('Steam games are the games category, and every category gets its count item', () => {
  assert.equal(app('Starfall Valley')?.facts?.category, 'games');
  const cats = items.filter((i) => i.kind === 'app-category');
  assert.deepEqual(cats.map((c) => c.key).sort(), ['games', 'uncategorized']);
  assert.equal(cats.find((c) => c.key === 'games')?.facts?.apps, 1);
});

test('recent work: editor folders and recent file names, newest first, never folders', () => {
  const vscode = items.filter((i) => i.kind === 'recent-project' && i.facts?.app === 'VS Code');
  assert.deepEqual(
    vscode.map((i) => i.label),
    ['harbor']
  );
  const docs = items.filter((i) => i.kind === 'recent-doc').map((i) => i.label);
  assert.deepEqual(docs, ['Trip notes.docx', 'Budget draft.xlsx']);
});

test('no PowerShell answer skips the scanner with the reason', async () => {
  await assert.rejects(
    windowsAppItems(ctxFor(home, [], NOW), async () => null),
    (err) => err instanceof ScanSkipped && /PowerShell/.test(err.message)
  );
  assert.equal(parseAppsData([1, 2]), null);
  assert.deepEqual(parseAppsData({ start: 'x' }), { start: [], installed: [], used: [] });
});
