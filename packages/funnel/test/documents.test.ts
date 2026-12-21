import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { closeSync, mkdirSync, openSync, ftruncateSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  filesScanner,
  MAX_DOCS,
  pickDocuments,
  readDocuments,
  unreadablePath,
  type FoundFile
} from '../src/scanners/files.ts';
import { available } from '@uuli/platform';
import { collapse, extractText, wordCount } from '../src/scanners/documents.ts';
import { countList, mediaFacts } from '../src/scanners/files.ts';
import { mdlsMulti } from '../src/scanners/apps.ts';
import { cloudCheckFails, ctxFor, makePdf, notMac, tempHome } from './helpers.ts';
import { makeDocx, makeOdt, wordParagraph } from './document-fixtures.ts';

/** The Mac reads Word, RTF and OpenDocument with textutil; every other system with office.ts. */
const MAC = process.platform === 'darwin';

let home: string;
let cleanup: () => void;

before(() => {
  ({ home, cleanup } = tempHome());
  const docs = join(home, 'Documents');
  mkdirSync(docs, { recursive: true });
  writeFileSync(
    join(docs, 'Orbit notes.pdf'),
    makePdf(['Orbital mechanics primer', 'Second page on rockets'])
  );
  writeFileSync(join(docs, 'recipe.txt'), 'Sourdough   loaf:\n\nflour, water,  salt.');
  writeFileSync(join(docs, 'letter.md'), '# Dear Ana\n\nThe kiln is ready.');
  // On the Mac its own converter writes them, as a real program would.
  for (const [name, ext] of [
    ['Garden Plan.docx', 'docx'],
    ['Kiln notes.odt', 'odt']
  ]) {
    if (MAC)
      execFileSync('/usr/bin/textutil', [
        '-convert',
        ext,
        '-output',
        join(docs, name),
        join(docs, 'recipe.txt')
      ]);
    else {
      const paragraphs = ['Sourdough loaf:', 'flour, water, salt.'];
      writeFileSync(
        join(docs, name),
        ext === 'docx'
          ? makeDocx(paragraphs.map(wordParagraph).join(''))
          : makeOdt(paragraphs.map((p) => `<text:p>${p}</text:p>`).join(''))
      );
    }
  }
  writeFileSync(join(docs, 'trip.rtf'), '{\\rtf1\\ansi Lisbon in spring with the tram.}');
  // Never read: a secrets file, a giant file, and anything inside a code repo.
  writeFileSync(join(docs, 'passwords.txt'), 'hunter2');
  const big = openSync(join(docs, 'huge.txt'), 'w');
  ftruncateSync(big, 51 * 1024 * 1024);
  closeSync(big);
  mkdirSync(join(docs, 'kiln-app', '.git'), { recursive: true });
  writeFileSync(join(docs, 'kiln-app', 'README.md'), 'A repo readme.');
  const old = new Date('2024-01-15T12:00:00Z');
  utimesSync(join(docs, 'letter.md'), old, old);
});

after(() => cleanup());

test('extractText reads PDF, Markdown and text, whitespace collapsed', async () => {
  const docs = join(home, 'Documents');
  const pdf = await extractText(join(docs, 'Orbit notes.pdf'), 'pdf');
  assert.equal(pdf?.pages, 2);
  assert.match(pdf?.text ?? '', /Orbital mechanics primer Second page on rockets/);
  assert.equal(
    (await extractText(join(docs, 'recipe.txt'), 'txt'))?.text,
    'Sourdough loaf: flour, water, salt.'
  );
  assert.equal(
    (await extractText(join(docs, 'letter.md'), 'md'))?.text,
    '# Dear Ana The kiln is ready.'
  );
  assert.equal(await extractText(join(docs, 'x.exe'), 'exe'), null);
  assert.equal(await extractText(join(docs, 'missing.pdf'), 'pdf'), null);
});

test('extractText reads Word, RTF and OpenDocument on every system', async () => {
  const docs = join(home, 'Documents');
  assert.equal(
    (await extractText(join(docs, 'trip.rtf'), 'rtf'))?.text,
    'Lisbon in spring with the tram.'
  );
  assert.match(
    (await extractText(join(docs, 'Garden Plan.docx'), 'DOCX'))?.text ?? '',
    /Sourdough loaf: flour, water, salt\./
  );
  assert.match(
    (await extractText(join(docs, 'Kiln notes.odt'), 'odt'))?.text ?? '',
    /Sourdough loaf: flour, water, salt\./
  );
});

test(
  'off the Mac, a damaged Word file or one over 50 MB gives null and the old .doc is not read',
  { skip: MAC && 'the Mac reads these with textutil' },
  async () => {
    const elsewhere = join(home, 'Elsewhere');
    mkdirSync(elsewhere, { recursive: true });
    const broken = join(elsewhere, 'broken.docx');
    writeFileSync(broken, 'PK but not really a zip');
    assert.equal(await extractText(broken, 'docx'), null);
    // A real Word file, made big by a picture kept unpacked: never read past its size.
    const huge = join(elsewhere, 'huge.docx');
    const picture = {
      name: 'word/media/photo.bin',
      data: Buffer.alloc(51 * 1024 * 1024),
      stored: true
    };
    writeFileSync(huge, makeDocx(wordParagraph('Too big to read'), [picture]));
    assert.equal(await extractText(huge, 'docx'), null);
    const old = join(elsewhere, 'memo.doc');
    writeFileSync(old, makeDocx(wordParagraph('An old memo')));
    assert.equal(await extractText(old, 'doc'), null);
  }
);

test('collapse caps at 20 KB and wordCount counts words', () => {
  assert.equal(collapse('a'.repeat(30_000)).length, 20 * 1024);
  assert.equal(wordCount("Ana's kiln, re-fired twice."), 4);
});

test('files scanner reads document text only with the documents switch', async () => {
  const folders = [join(home, 'Documents')];
  const off = await filesScanner.run(ctxFor(home, folders));
  assert.equal(off.filter((i) => i.kind === 'doc').length, 0);
  assert.ok(off.every((i) => i.body === undefined));

  const on = await filesScanner.run(ctxFor(home, folders, new Date(), { documents: true }));
  const docs = on.filter((i) => i.kind === 'doc');
  assert.deepEqual(
    docs.map((d) => d.label).sort(),
    [
      'Garden Plan.docx',
      'Kiln notes.odt',
      'trip.rtf',
      'Orbit notes.pdf',
      'letter.md',
      'recipe.txt',
      'passwords.txt'
    ].sort()
  );
  const pdf = docs.find((d) => d.label === 'Orbit notes.pdf');
  assert.deepEqual(pdf?.facts, { type: 'pdf', words: 7, folder: 'Documents', pages: 2 });
  assert.equal(pdf?.key, join('~', 'Documents', 'Orbit notes.pdf'));
  assert.ok(pdf?.body?.includes('Orbital'));
  assert.ok(!pdf?.text.includes('Orbital'), 'the text never carries the body');
  // Markdown comes after the preferred kinds, so it is last.
  assert.equal(docs.at(-1)?.label, 'letter.md');
});

/** A found file in `/h/<folder>`, with this system's separators, as the scanner lists them. */
const found = (
  name: string,
  folder: string,
  mtime: number,
  extra: Partial<FoundFile> = {}
): FoundFile => ({
  path: join('/h', folder, name),
  folder: join('/h', folder),
  name,
  ext: name.split('.').pop() ?? '',
  bytes: 10,
  at: mtime,
  mtime,
  site: null,
  inRepo: false,
  bundle: false,
  ...extra
});

test('pickDocuments prefers everyday folders and real documents, newest first', () => {
  const picked = pickDocuments(
    [
      found('a.md', 'Documents', 5),
      found('b.pdf', 'gitroot', 9),
      found('c.pdf', 'Downloads', 1),
      found('d.txt', 'Desktop', 3),
      found('e.txt', 'Documents', 2, { inRepo: true }),
      found('f.pdf', 'Documents', 4, { path: join('/h', 'Documents', 'node_modules', 'f.pdf') }),
      found('my secrets.txt', 'Documents', 8),
      found('g.txt', 'Documents', 7, { bytes: 60 * 1024 * 1024 })
    ],
    10
  ).map((x) => x.name);
  assert.deepEqual(picked, ['my secrets.txt', 'd.txt', 'c.pdf', 'a.md', 'b.pdf']);
  assert.equal(unreadablePath(join('/h', 'Apps', 'Thing.app', 'Contents', 'x.txt')), true);
});

test('pickDocuments picks Word, RTF and OpenDocument everywhere, and the old .doc only on the Mac', () => {
  const picked = pickDocuments([
    found('a.docx', 'Documents', 5),
    found('b.rtf', 'Documents', 4),
    found('c.odt', 'Documents', 3),
    found('e.doc', 'Documents', 2),
    found('d.pdf', 'Documents', 1)
  ]).map((x) => x.name);
  assert.equal(available('document-word'), true);
  assert.deepEqual(picked, ['a.docx', 'b.rtf', 'c.odt', ...(MAC ? ['e.doc'] : []), 'd.pdf']);
});

test('a document kept only in the cloud is never opened, and the log counts it', async () => {
  const docs = join(home, 'Documents');
  const onDisk = (name: string, mtime: number) =>
    found(name, 'Documents', mtime, { path: join(docs, name), folder: docs });
  const files = [
    onDisk('recipe.txt', 4),
    onDisk('Garden Plan.docx', 3),
    onDisk('letter.md', 2),
    onDisk('Orbit notes.pdf', 1)
  ];
  const cloud = new Set([join(docs, 'recipe.txt'), join(docs, 'Garden Plan.docx')]);
  const asked: string[] = [];
  const lines: string[] = [];
  const ctx = {
    ...ctxFor(home, [docs], new Date(), { documents: true }),
    log: (m: string) => lines.push(m)
  };
  const items = await readDocuments(files, ctx, async (paths) => {
    asked.push(...paths);
    return new Set(paths.filter((p) => cloud.has(p)));
  });
  assert.deepEqual(asked.sort(), files.map((f) => f.path).sort(), 'asked once, before any read');
  assert.deepEqual(items.map((i) => i.label).sort(), ['Orbit notes.pdf', 'letter.md']);
  assert.ok(lines.includes('2 documents kept only in the cloud were not read'), lines.join('\n'));
});

test('documents kept only in the cloud do not use up the cap', async () => {
  const docs = join(home, 'Documents');
  // A full cap of newer documents, all online only, and one older document on this PC.
  const cloud = Array.from({ length: MAX_DOCS }, (_, i) =>
    found(`cloud ${i}.md`, 'Documents', 10 + i, { path: join(docs, `cloud ${i}.md`), folder: docs })
  );
  const here = found('letter.md', 'Documents', 1, { path: join(docs, 'letter.md'), folder: docs });
  const online = new Set(cloud.map((f) => f.path));
  const ctx = ctxFor(home, [docs], new Date(), { documents: true });
  const items = await readDocuments([...cloud, here], ctx, async () => online);
  assert.deepEqual(
    items.map((i) => i.label),
    ['letter.md']
  );
});

test('when the cloud check fails, no document is opened and the log says the check failed', async () => {
  const docs = join(home, 'Documents');
  const files = [
    found('letter.md', 'Documents', 2, { path: join(docs, 'letter.md'), folder: docs })
  ];
  const lines: string[] = [];
  const ctx = {
    ...ctxFor(home, [docs], new Date(), { documents: true }),
    log: (m: string) => lines.push(m)
  };
  assert.deepEqual(await readDocuments(files, ctx, cloudCheckFails), []);
  // Not "kept only in the cloud": nothing is known about where the document's contents are.
  assert.deepEqual(lines, [
    'Could not check which documents are kept only in the cloud, so 1 were not read'
  ]);
});

test('mediaFacts keeps durations, sizes, camera and an author count, never names', () => {
  assert.deepEqual(mediaFacts(['', '125.6', '', '', '', ''], 'audio'), { durationSec: 126 });
  assert.deepEqual(mediaFacts(['', '', '4032', '3024', '"iPhone 15 Pro"', ''], 'image'), {
    width: 4032,
    height: 3024,
    device: 'iPhone 15 Pro'
  });
  assert.deepEqual(mediaFacts(['', '', '', '', '', '(\n    "Ana",\n    "Ben"\n)'], 'document'), {
    authors: 2
  });
  assert.equal(countList(''), 0);
  assert.equal(countList('"Solo"'), 1);
});

test(
  'mdlsMulti returns values in the order asked, though mdls sorts them',
  { skip: notMac('mdls') },
  async () => {
    const [row] = await mdlsMulti(
      ['kMDItemFSName', 'kMDItemContentType'],
      ['/System/Applications/Chess.app']
    );
    assert.equal(row[0], 'Chess.app');
    assert.equal(row[1], 'com.apple.application-bundle');
  }
);
