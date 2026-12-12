// Windows' Mark of the Web: what a Zone.Identifier stream says, which marks count as a
// download, and how a mark that cannot be read is answered. The stream reader is a stand-in
// except in the last test, which writes real streams on Windows. Every site is fictional.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { downloadMarks, isDownload, parseZoneIdentifier } from '../src/downloads.ts';
import { cloudOnly } from '../src/cloud.ts';

const BROWSER_MARK =
  '[ZoneTransfer]\r\nZoneId=3\r\nReferrerUrl=https://www.example.org/downloads\r\nHostUrl=https://cdn.example-files.net/kit/setup.zip\r\n';

const errno = (code: string) => Object.assign(new Error(code), { code });

/** A stream reader answering fixed text or failing with an error code, by path. */
const streams =
  (by: Record<string, string | { fail: string }>, asked: string[] = []) =>
  async (path: string): Promise<string> => {
    asked.push(path);
    const v = by[path];
    if (v === undefined) throw errno('ENOENT');
    if (typeof v === 'string') return v;
    throw errno(v.fail);
  };

const noCloud = async () => new Set<string>();

test('a browser mark gives its zone, the file address and the page it was saved from', () => {
  assert.deepEqual(parseZoneIdentifier(BROWSER_MARK), {
    zone: 3,
    hostUrl: 'https://cdn.example-files.net/kit/setup.zip',
    referrerUrl: 'https://www.example.org/downloads'
  });
});

test('a mark is read whatever its line endings, key case or byte-order mark', () => {
  assert.deepEqual(
    parseZoneIdentifier('\uFEFF[ZoneTransfer]\nzoneid = 4\nHOSTURL=about:internet'),
    {
      zone: 4,
      hostUrl: 'about:internet',
      referrerUrl: null
    }
  );
  // A byte-order mark right before the first key would otherwise hide the zone.
  assert.equal(parseZoneIdentifier('\uFEFFZoneId=3\r\n').zone, 3);
});

test('a mark with no zone, or a zone that is not a number, has a null zone', () => {
  assert.equal(parseZoneIdentifier('[ZoneTransfer]\r\n').zone, null);
  assert.equal(parseZoneIdentifier('[ZoneTransfer]\r\nZoneId=three\r\n').zone, null);
  assert.equal(parseZoneIdentifier('ZoneId=\r\n').zone, null);
});

test('every zone but this computer counts as a download, and so does any address', () => {
  const mark = (zone: number | null, hostUrl: string | null = null) => ({
    zone,
    hostUrl,
    referrerUrl: null
  });
  for (const zone of [1, 2, 3, 4]) assert.equal(isDownload(mark(zone)), true, `zone ${zone}`);
  assert.equal(isDownload(mark(null)), true, 'a zone that cannot be read');
  assert.equal(isDownload(mark(0)), false, 'this computer');
  assert.equal(isDownload(mark(0, 'https://files.example.net/a.txt')), true, 'with an address');
  assert.equal(
    isDownload({ zone: 0, hostUrl: null, referrerUrl: 'https://www.example.org/' }),
    true,
    'with a page'
  );
});

test('no stream is no mark; any other failure leaves that one path unknown', async () => {
  const read = streams({
    'C:\\Docs\\kit.zip': BROWSER_MARK,
    'C:\\Docs\\denied.docx': { fail: 'EPERM' },
    'C:\\Docs\\busy.md': { fail: 'EBUSY' }
  });
  const answer = await downloadMarks(
    ['C:\\Docs\\kit.zip', 'C:\\Docs\\mine.md', 'C:\\Docs\\denied.docx', 'C:\\Docs\\busy.md'],
    { os: 'win32', read, cloud: noCloud }
  );
  assert.deepEqual([...answer.marks.keys()], ['C:\\Docs\\kit.zip']);
  assert.deepEqual([...answer.unknown].sort(), ['C:\\Docs\\busy.md', 'C:\\Docs\\denied.docx']);
});

test('a file kept only in the cloud is never opened, not even its mark, and is unknown', async () => {
  const asked: string[] = [];
  const read = streams({ 'C:\\OneDrive\\plan.docx': BROWSER_MARK }, asked);
  const answer = await downloadMarks(['C:\\OneDrive\\plan.docx', 'C:\\Docs\\mine.md'], {
    os: 'win32',
    read,
    cloud: async () => new Set(['C:\\OneDrive\\plan.docx'])
  });
  assert.deepEqual(asked, ['C:\\Docs\\mine.md']);
  assert.equal(answer.marks.size, 0);
  assert.deepEqual([...answer.unknown], ['C:\\OneDrive\\plan.docx']);
});

test('when the cloud check fails, no mark is read and every path is unknown', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const asked: string[] = [];
  const paths = ['C:\\Docs\\a.md', 'C:\\Docs\\b.md'];
  const answer = await downloadMarks(paths, {
    os: 'win32',
    read: streams({}, asked),
    cloud: (p) =>
      cloudOnly(p, {
        os: 'win32',
        attributes: async () => {
          throw new Error('koffi did not load');
        }
      })
  });
  assert.deepEqual(asked, []);
  assert.deepEqual([...answer.unknown], paths);
});

test('off Windows no mark exists, so nothing is read and every path is unknown', async () => {
  for (const os of ['darwin', 'linux'] as const) {
    const asked: string[] = [];
    const answer = await downloadMarks(['/Users/ana/Documents/a.md'], {
      os,
      read: streams({ '/Users/ana/Documents/a.md': BROWSER_MARK }, asked),
      cloud: noCloud
    });
    assert.deepEqual(asked, [], os);
    assert.equal(answer.marks.size, 0, os);
    assert.deepEqual([...answer.unknown], ['/Users/ana/Documents/a.md'], os);
  }
});

test(
  "on Windows the real stream is read, in UTF-16 or with a byte-order mark too: a saved file's mark, nothing for a file or folder without one",
  { skip: process.platform !== 'win32' && 'needs NTFS alternate data streams' },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'uuli-marks-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const saved = join(dir, 'setup.zip');
    const wide = join(dir, 'guide.pdf');
    const marked = join(dir, 'slides.pptx');
    const mine = join(dir, 'notes.md');
    const folder = join(dir, 'Project');
    for (const f of [saved, wide, marked, mine]) writeFileSync(f, 'fictional');
    writeFileSync(`${saved}:Zone.Identifier`, BROWSER_MARK);
    // The first line a key, so a byte-order mark left in the text would hide the zone.
    const keyFirst = 'ZoneId=3\r\nHostUrl=https://files.example.net/guide.pdf\r\n';
    writeFileSync(
      `${wide}:Zone.Identifier`,
      Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(keyFirst, 'utf16le')])
    );
    writeFileSync(
      `${marked}:Zone.Identifier`,
      Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(keyFirst, 'utf8')])
    );
    mkdirSync(folder);
    const answer = await downloadMarks([saved, wide, marked, mine, folder]);
    const guide = { zone: 3, hostUrl: 'https://files.example.net/guide.pdf', referrerUrl: null };
    assert.deepEqual(
      answer.marks,
      new Map([
        [saved, parseZoneIdentifier(BROWSER_MARK)],
        [wide, guide],
        [marked, guide]
      ])
    );
    assert.equal(answer.unknown.size, 0);
  }
);
