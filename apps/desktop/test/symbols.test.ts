import { execFileSync } from 'node:child_process';
import {
  linuxIdentity,
  pdbIdentity,
  verifyCodeView,
  verifyPackage
} from '../scripts/native-symbols.ts';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { test } from 'node:test';
import { positions } from '../../core/src/lib/diagnostic-frames.ts';
import { collectMaps, lookup } from '../scripts/symbols.ts';

test('offline lookup uses the exact shipped JS, distinct route entries and one-based coordinates', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'uuli-symbols-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const core = join(root, 'core');
  const stage = join(root, 'stage');
  const out = join(root, 'private');
  const paths = [
    'client/_app/immutable/chunks/abc.js',
    'server/chunks/ask.js',
    'server/entries/hooks.server.js',
    'server/entries/endpoints/api/one/_server.ts.js',
    'server/entries/endpoints/api/two/_server.ts.js'
  ];
  for (const [i, file] of paths.entries()) {
    const code = join(core, '.svelte-kit/output', file);
    const map = join(core, '.svelte-kit/symbols', file + '.map');
    const shipped = join(stage, file);
    for (const path of [code, map, shipped]) mkdirSync(dirname(path), { recursive: true });
    for (const path of [code, shipped]) writeFileSync(path, '\n   x();');
    const source = relative(dirname(code), join(core, 'src', i + '.ts'));
    writeFileSync(
      map,
      JSON.stringify({ version: 3, sources: [source], names: [], mappings: ';GAEI' })
    );
  }
  const files = collectMaps(core, stage, out);
  const commit = 'a'.repeat(40);
  writeFileSync(join(out, 'symbols.json'), JSON.stringify({ files, commit }));
  const build = commit.slice(0, 12);
  for (const [i, path] of paths.entries()) {
    const client = path.startsWith('client/');
    const stack = client
      ? `@http://127.0.0.1:4600/${path.slice('client/'.length)}:2:4`
      : `    at file:///app/core/build/${path}:2:4`;
    const [frame] = positions(Object.assign(new Error(), { stack }), client ? 'client' : 'server');
    const id = createHash('sha256').update(frame.base).digest('hex').slice(0, 12);
    assert.equal(lookup(out, build, id, frame.line, frame.column), `apps/core/src/${i}.ts:3:5`);
    assert.throws(() => lookup(out, build, id, 2, 3), /No mapping/);
    assert.throws(() => lookup(out, build, id, 3, 1), /No mapping/);
    assert.throws(() => lookup(out, 'wrong', id, 2, 4), /Wrong build/);
    assert.throws(() => lookup(out, build, id, 2, 0), /positive integers/);
  }
  assert.throws(() => lookup(out, build, '../other', 2, 4), /Unknown file/);
  writeFileSync(join(stage, paths[0]), 'different');
  assert.throws(() => collectMaps(core, stage, out), /Staged code differs/);
});

test('Windows rejects a mismatched PDB GUID, age or corrupt directory', () => {
  const pdb = Buffer.alloc(6 * 4096);
  pdb.write('Microsoft C/C++ MSF 7.00\r\n\x1aDS\0\0\0');
  pdb.writeUInt32LE(4096, 32);
  pdb.writeUInt32LE(20, 44);
  pdb.writeUInt32LE(1, 52);
  pdb.writeUInt32LE(2, 4096);
  [2, 32, 28, 3, 5].forEach((value, i) => pdb.writeUInt32LE(value, 8192 + 4 * i));
  const guid = '00112233445566778899aabbccddeeff';
  pdb.writeUInt32LE(1, 5 * 4096 + 8);
  pdb.write(guid, 5 * 4096 + 12, 'hex');
  const expected = guid + '01000000';
  const exe = Buffer.concat([
    Buffer.from('RSDS'),
    Buffer.from(expected, 'hex'),
    Buffer.from('uuli.pdb')
  ]);
  assert.equal(pdbIdentity(pdb), expected);
  verifyCodeView(exe, expected);
  assert.throws(() => verifyCodeView(exe.subarray(4), expected));
  for (const position of [8, 12]) {
    pdb[5 * 4096 + position] ^= 1;
    assert.throws(() => verifyCodeView(exe, pdbIdentity(pdb)));
    pdb[5 * 4096 + position] ^= 1;
  }
  pdb.writeUInt32LE(50, 8192 + 16);
  assert.throws(() => pdbIdentity(pdb));
});

test(
  'Linux retains matching private line tables and strips the installer executable',
  { skip: process.platform !== 'linux' },
  (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'uuli-elf-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const exe = join(dir, 'uuli'),
      debug = exe + '.debug';
    execFileSync('cc', ['-g', '-Wl,--build-id', '-x', 'c', '-', '-o', exe], {
      input: 'int main(void){return 0;}'
    });
    execFileSync('objcopy', ['--only-keep-debug', exe, debug]);
    assert.throws(() => linuxIdentity(exe, debug));
    execFileSync('strip', ['--strip-all', exe]);
    assert.ok(linuxIdentity(exe, debug));
    assert.throws(() => linuxIdentity(exe, exe));
    assert.throws(() => linuxIdentity(process.execPath, debug));
  }
);

test('Linux package verification permits only the matching Tauri stamp', () => {
  const exe = (tag: string, end = 'code') => Buffer.from('elf__TAURI_BUNDLE_TYPE_VAR_' + tag + end);
  for (const format of ['DEB', 'RPM'] as const) {
    verifyPackage(exe('UNK'), exe(format), format);
    verifyPackage(exe(format), exe(format), format);
    assert.throws(() => verifyPackage(exe('UNK'), exe(format, 'changed'), format));
    assert.throws(() => verifyPackage(exe('UNK'), exe('BAD'), format));
  }
});
