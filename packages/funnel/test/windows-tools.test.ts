// Windows tools: command names from Windows file names, and the package folders
// Windows keeps, read from temp folders so it runs on any system. Names are invented.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RawItem } from '@uuli/contract';
import { commandName, notableClis } from '../src/scanners/cli-tools.ts';
import { steamLibraries, windowsToolItems } from '../src/scanners/windows/tools.ts';
import { tempHome } from './helpers.ts';

let home: string;
let cleanup: () => void;
let items: RawItem[];

before(async () => {
  ({ home, cleanup } = tempHome());
  const mk = (...parts: string[]) => mkdirSync(join(home, ...parts), { recursive: true });
  mk('scoop', 'apps', 'scoop');
  mk('scoop', 'apps', 'ripgrep');
  mk('ProgramData', 'chocolatey', 'lib', 'chocolatey');
  mk('ProgramData', 'chocolatey', 'lib', 'nodejs-lts');
  mk('PF86', 'Steam', 'steamapps', 'common', 'Harbor Lights');
  mk('PF86', 'Steam', 'steamapps', 'common', 'Steamworks Shared');
  mk('Games', 'steamapps', 'common', 'Starfall Valley');
  const library = join(home, 'Games').replace(/\\/g, '\\\\');
  writeFileSync(
    join(home, 'PF86', 'Steam', 'steamapps', 'libraryfolders.vdf'),
    `"libraryfolders"\n{\n\t"0"\n\t{\n\t\t"path"\t\t"${library}"\n\t\t"label"\t\t""\n\t}\n}\n`
  );
  mk('AppData', 'Local', 'Microsoft', 'Windows', 'Fonts');
  for (const f of ['Inkwell.ttf', 'Inkwell Bold.ttf'])
    writeFileSync(join(home, 'AppData', 'Local', 'Microsoft', 'Windows', 'Fonts', f), '');
  items = await windowsToolItems(home, {
    programData: join(home, 'ProgramData'),
    programFilesX86: join(home, 'PF86')
  });
});

after(() => cleanup());

test('on Windows a command is its file name without .exe or .cmd, in any case', () => {
  assert.equal(commandName('Git.EXE', 'win32'), 'git');
  assert.equal(commandName('npm.cmd', 'win32'), 'npm');
  assert.equal(commandName('npm.cmd', 'darwin'), 'npm.cmd');
});

test('notableClis finds allowlisted programs and launchers on a Windows PATH', async () => {
  const bin = join(home, 'bin');
  mkdirSync(bin);
  for (const n of ['ffmpeg.exe', 'Claude.cmd', 'R.exe', 'my-private-script.exe', 'ffmpeg.dll'])
    writeFileSync(join(bin, n), '');
  assert.deepEqual(await notableClis([bin], 'win32'), ['R', 'ffmpeg', 'claude']);
});

test('Scoop and Chocolatey packages by name, the managers themselves left out', () => {
  const via = (v: string) => items.filter((i) => i.facts?.via === v).map((i) => i.label);
  assert.deepEqual(via('scoop'), ['ripgrep']);
  assert.deepEqual(via('chocolatey'), ['nodejs-lts']);
});

test('Steam games come from every Steam library, without Steamworks', () => {
  assert.deepEqual(steamLibraries('"path"\t\t"D:\\\\Games"'), ['D:\\Games']);
  const games = items.filter((i) => i.kind === 'game').map((i) => i.label);
  assert.deepEqual(games.sort(), ['Harbor Lights', 'Starfall Valley']);
});

test('fonts the person added are counted, never named', () => {
  const fonts = items.find((i) => i.kind === 'fonts');
  assert.equal(fonts?.weight, 2);
  assert.equal(fonts?.text, 'Added 2 fonts of their own.');
});
