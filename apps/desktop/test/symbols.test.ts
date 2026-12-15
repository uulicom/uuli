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
