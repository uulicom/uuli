// "Your voice" off the Mac. On Windows a document is the user's own unless its Mark of the Web
// says it came from elsewhere; on Linux, which keeps no download record, no document is read at
// all, since a saved file would pass for the user's own writing (hard rule 2). Fictional text.
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { available } from '@uuli/platform';
import { ownFiles, readOwnFile } from '../src/writing/read.ts';
import { cloudCheckFails, tempHome } from './helpers.ts';

const PROSE =
  'I think the second draft is stronger. It says what the studio does in one breath, and it sounds like us.\n';
const ON_WINDOWS = process.platform !== 'win32' && 'needs NTFS alternate data streams';

/** A Documents folder in a temp home, with each of `names` holding the same prose. */
function documents(t: { after: (fn: () => void) => void }, names: string[]): string {
  const { home, cleanup } = tempHome();
  t.after(cleanup);
  const docs = join(home, 'Documents');
  mkdirSync(docs);
  for (const name of names) writeFileSync(join(docs, name), PROSE);
  return docs;
}

const markAs = (file: string, lines: string[]) =>
  writeFileSync(`${file}:Zone.Identifier`, ['[ZoneTransfer]', ...lines].join('\r\n'));

/** The names of the files `ownFiles` keeps in `docs`. */
const names = async (docs: string, findCloudOnly?: Parameters<typeof ownFiles>[2]) =>
  (await ownFiles([docs], 400, findCloudOnly)).map((f) => basename(f.path)).sort();

test(
  'on Linux no document counts as writing the user did, and none is read',
  {
    skip: available('voice-study-documents')
      ? 'this system records downloads, so documents are read here'
      : false
  },
  async (t) => {
    const docs = documents(t, ['studio voice.md']);
    const note = join(docs, 'studio voice.md');
    // Without the gate the download check is asked for and refused here; keep that out of the log.
    t.mock.method(console, 'warn', () => {});
    assert.deepEqual(await ownFiles([docs]), []);
    const s = statSync(note);
    const file = {
      path: note,
      kind: 'document' as const,
      fingerprint: `${s.size}:${Math.floor(s.mtimeMs)}`,
      mtime: s.mtimeMs
    };
    assert.deepEqual(await readOwnFile(file), []);
  }
);

test(
  'on Windows a document marked as saved from any zone but this computer is left out',
  { skip: ON_WINDOWS },
  async (t) => {
    const docs = documents(t, [
      'mine.md',
      'from this pc.md',
      'intranet.md',
      'trusted.md',
      'internet.md',
      'restricted.md',
      'no zone.md',
      'local with page.md',
      'secrets.md',
      'old letter.doc'
    ]);
    markAs(join(docs, 'from this pc.md'), ['ZoneId=0']);
    markAs(join(docs, 'intranet.md'), ['ZoneId=1']);
    markAs(join(docs, 'trusted.md'), ['ZoneId=2']);
    markAs(join(docs, 'internet.md'), ['ZoneId=3', 'HostUrl=https://files.example.net/a.md']);
    markAs(join(docs, 'restricted.md'), ['ZoneId=4']);
    markAs(join(docs, 'no zone.md'), []);
    markAs(join(docs, 'local with page.md'), ['ZoneId=0', 'ReferrerUrl=https://www.example.org/']);
    const warn = t.mock.method(console, 'warn', () => {});
    // A secrets name is never read, and the old `.doc` has no reader off the Mac.
    assert.deepEqual(await names(docs), ['from this pc.md', 'mine.md']);
    assert.equal(warn.mock.calls.length, 0);
    const mine = (await ownFiles([docs])).find((f) => basename(f.path) === 'mine.md')!;
    const read = await readOwnFile(mine);
    assert.equal(read[0].source, 'documents');
    assert.equal(read[0].text, PROSE.trim());
  }
);

test(
  'on Windows a document whose mark cannot be read is left out, and the log counts it',
  { skip: ON_WINDOWS },
  async (t) => {
    const docs = documents(t, ['mine.md', 'denied.md']);
    const denied = join(docs, 'denied.md');
    // A mark that, read, would keep the file. Everyone may then list and stat the file but not
    // read its data, so the mark cannot be read. (With no mark at all, Windows answers "no such
    // stream" before it checks access: no mark, the user's own.)
    markAs(denied, ['ZoneId=0']);
    // Denying reads leaves delete allowed, so the temp home still goes.
    execFileSync('icacls', [denied, '/deny', '*S-1-1-0:(RD)']);
    const warn = t.mock.method(console, 'warn', () => {});
    assert.deepEqual(await names(docs), ['mine.md']);
    assert.deepEqual(
      warn.mock.calls.map((c) => c.arguments.join(' ')),
      ['Could not read where 1 documents came from, so the voice study left them out']
    );
  }
);

test(
  'on Windows a document kept only in the cloud is never read, and none when that check fails',
  { skip: ON_WINDOWS },
  async (t) => {
    const docs = documents(t, ['mine.md', 'online only.md']);
    const online = join(docs, 'online only.md');
    assert.deepEqual(await names(docs, async () => new Set([online])), ['mine.md']);
    t.mock.method(console, 'warn', () => {});
    assert.deepEqual(await names(docs, cloudCheckFails), []);
  }
);
