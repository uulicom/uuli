import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Missed } from '@uuli/contract';
import { filesScanner } from '../src/scanners/files.ts';
import { isCredentialFile } from '../src/guard.ts';
import { ScanSkipped } from '../src/types.ts';
import { noFolderRead } from '../src/util/fs.ts';
import { NO_CHMOD_DENY, ctxFor, tempHome } from './helpers.ts';

let home: string;
let cleanup: () => void;

before(() => {
  ({ home, cleanup } = tempHome());
  const downloads = join(home, 'Downloads');
  mkdirSync(join(downloads, 'unzipped'), { recursive: true });
  writeFileSync(join(downloads, 'Drifting_Orb_loop-fixed.wav'), 'x'.repeat(1000));
  writeFileSync(join(downloads, 'AuthKey_ABC123.p8'), 'k');
  writeFileSync(join(downloads, 'quarterly report.pdf'), 'p');
  writeFileSync(join(downloads, '.DS_Store'), '');
  writeFileSync(join(downloads, 'unzipped', 'inside.txt'), 'deeper than one level');
  mkdirSync(join(downloads, 'Deck.key'));
  const docs = join(home, 'Documents');
  mkdirSync(join(docs, 'a', 'b'), { recursive: true });
  writeFileSync(join(docs, 'top.md'), 't');
  writeFileSync(join(docs, 'a', 'second.md'), 's');
  writeFileSync(join(docs, 'a', 'b', 'third.md'), 'too deep');
  const old = new Date('2024-01-15T12:00:00Z');
  utimesSync(join(docs, 'top.md'), old, old);
});

after(() => cleanup());

test('files scanner lists names to the right depth and never deeper', async () => {
  const items = await filesScanner.run(
    ctxFor(home, [join(home, 'Downloads'), join(home, 'Documents')])
  );
  const files = items.filter((i) => i.kind === 'file');
  const names = files.map((f) => f.label).sort();
  assert.deepEqual(names, [
    'AuthKey_ABC123.p8',
    'Deck.key',
    'Drifting_Orb_loop-fixed.wav',
    'quarterly report.pdf',
    'second.md',
    'top.md'
  ]);

  const wav = files.find((f) => f.label === 'Drifting_Orb_loop-fixed.wav');
  assert.ok(wav);
  // The key keeps this system's separator: "~\Downloads\..." on Windows.
  assert.equal(wav.key, join('~', 'Downloads', 'Drifting_Orb_loop-fixed.wav'));
  assert.match(
    wav.text,
    /^Downloaded \d{4}-\d{2}-\d{2}: Drifting_Orb_loop-fixed\.wav \(audio\), in ~.Downloads\.$/
  );
  assert.equal(wav.facts?.bytes, 1000);
  assert.equal(wav.facts?.type, 'audio');
  assert.deepEqual(wav.tokens, ['drifting', 'loop']);

  const key = files.find((f) => f.label === 'AuthKey_ABC123.p8');
  assert.ok(key && isCredentialFile(key));
  const deck = files.find((f) => f.label === 'Deck.key');
  assert.equal(deck?.facts?.type, 'slides');

  const folders = items.filter((i) => i.kind === 'folder');
  assert.deepEqual(folders.map((f) => [f.label, f.facts?.files]).sort(), [
    ['Documents', 2],
    ['Downloads', 4]
  ]);

  const types = items.filter((i) => i.kind === 'file-type');
  assert.equal(types.find((t) => t.key === 'md')?.weight, 2);
  const months = items.filter((i) => i.kind === 'file-month');
  // A file's month is its birth date. macOS moves that back when the fixture sets an older
  // modified time; Windows keeps the creation time, so there no file is from 2024.
  if (process.platform === 'darwin') assert.ok(months.some((m) => m.key === '2024-01'));
  assert.equal(
    months.reduce((n, m) => n + m.weight, 0),
    6
  );
  assert.match(filesScanner.summarize?.(items) ?? '', /Read 6 file names/);
});

test('files scanner skips when no picked folder can be read', async () => {
  await assert.rejects(filesScanner.run(ctxFor(home, [join(home, 'Nope')])), ScanSkipped);
});

test('files scanner says so when the picked folders do not exist', async () => {
  await assert.rejects(filesScanner.run(ctxFor(home, [join(home, 'Nope')])), {
    message: 'The picked folder does not exist'
  });
  await assert.rejects(filesScanner.run(ctxFor(home, [join(home, 'Nope'), join(home, 'No')])), {
    message: 'None of the 2 picked folders exist'
  });
});

test('a folder Uuli may not read keeps the could-not-be-read wording', () => {
  assert.equal(noFolderRead(['denied']), 'None of the picked folders could be read');
  assert.equal(
    noFolderRead(['denied', 'missing']),
    'None of the picked folders could be read, and 1 of them does not exist'
  );
});

test(
  'a folder inside a picked one that cannot be read is named as missed',
  { skip: NO_CHMOD_DENY },
  async () => {
    const t = tempHome();
    const docs = join(t.home, 'Documents');
    const shut = join(docs, 'shut');
    mkdirSync(shut, { recursive: true });
    writeFileSync(join(docs, 'open.md'), 'o');
    writeFileSync(join(shut, 'inside.md'), 'i');
    chmodSync(shut, 0o000);
    try {
      const missed: Missed[] = [];
      const items = await filesScanner.run({
        // A minute ahead, so a file written this millisecond is not after the scan's now.
        ...ctxFor(t.home, [docs], new Date(Date.now() + 60_000)),
        missed: (part, why) => missed.push({ part, why })
      });
      assert.deepEqual(missed, [{ part: join('~', 'Documents', 'shut'), why: 'denied' }]);
      assert.deepEqual(
        items.filter((i) => i.kind === 'file').map((i) => i.label),
        ['open.md']
      );
    } finally {
      chmodSync(shut, 0o755);
      t.cleanup();
    }
  }
);
