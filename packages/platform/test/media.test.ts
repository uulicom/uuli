// Photo, video and document details from the Windows Search index. The index answer is a
// stand-in, since no test can wait for Windows to index a temp folder; the last two tests run
// the real PowerShell query on Windows, against a folder outside the index and against a picture
// the index already holds, and are skipped, with the reason, on a PC where the index does not
// answer. Every name written here is fictional; the indexed picture's path is never printed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { indexedDetails, SEARCH_CONNECTION } from '../src/media.ts';
import { powershell } from '../src/powershell.ts';

/**
 * Why the real index cannot be asked here, or false when it can. The question is the smallest
 * the index takes, so a fault in the details query itself still fails its test.
 */
async function searchOff(): Promise<string | false> {
  if (process.platform !== 'win32') return 'needs Windows Search';
  const r = await powershell(
    `$conn = New-Object -ComObject ADODB.Connection
$conn.Open("${SEARCH_CONNECTION}")
$rs = $conn.Execute("SELECT TOP 1 System.ItemUrl FROM SystemIndex")
$rs.Close()
$conn.Close()`,
    { timeoutMs: 30_000 }
  );
  return r.ok ? false : 'Windows Search did not answer on this PC';
}
const noIndex = await searchOff();

/**
 * A picture under the profile that the index holds, by its path as the disk spells it (the way
 * a folder listing gives it), or why there is none. The index's URL is the only lead to it; the
 * disk's own spelling, not the URL, is what the test then asks with.
 */
async function indexedPicture(): Promise<{ path: string } | { skip: string }> {
  if (noIndex) return { skip: noIndex };
  const r = await powershell(
    `$conn = New-Object -ComObject ADODB.Connection
$conn.Open("${SEARCH_CONNECTION}")
$rs = $conn.Execute("SELECT TOP 1 System.ItemUrl FROM SystemIndex WHERE SCOPE='file:" + $env:USERPROFILE + "' AND System.Image.HorizontalSize > 0 AND System.Image.VerticalSize > 0")
if (-not $rs.EOF) { [string]$rs.Fields.Item(0).Value }
$rs.Close()
$conn.Close()`,
    { timeoutMs: 30_000 }
  );
  const url = r.ok ? r.stdout.trim() : '';
  const fromUrl = url.startsWith('file:') ? url.slice('file:'.length).replaceAll('/', '\\') : '';
  if (!fromUrl || !existsSync(fromUrl))
    return { skip: 'the index holds no picture in this profile' };
  return { path: realpathSync.native(fromUrl) };
}
const picture = await indexedPicture();

const PHOTO = 'C:\\Users\\ana\\Pictures\\harbour.jpg';
const CLIP = 'C:\\Users\\ana\\Videos\\launch.mp4';
const SONG = 'C:\\Users\\ana\\Music\\demo.wav';
const PAPER = 'C:\\Users\\ana\\Documents\\brief.docx';
const PHOTO_URL = 'file:C:/Users/ana/Pictures/harbour.jpg';
const CLIP_URL = 'file:C:/Users/ana/Videos/launch.mp4';
const SONG_URL = 'file:C:/Users/ana/Music/demo.wav';
const PAPER_URL = 'file:C:/Users/ana/Documents/brief.docx';

test('the index answer becomes seconds, a pixel size, a camera and an author count', async () => {
  const asked: string[][][] = [];
  const details = await indexedDetails([PHOTO, CLIP, SONG, PAPER], {
    os: 'win32',
    query: async (batches) => {
      asked.push(batches);
      return [
        [PHOTO_URL, null, 4032, 3024, null, null, ' Fictional Cam 7 ', null],
        [CLIP_URL, 1_255_000_000, null, null, 1920, 1080, null, null],
        [SONG_URL, 30_000_000, null, null, null, null, null, null],
        [PAPER_URL, null, null, null, null, null, null, 2]
      ];
    }
  });
  assert.deepEqual(asked, [[[PHOTO_URL, CLIP_URL, SONG_URL, PAPER_URL]]]);
  assert.deepEqual(
    details,
    new Map<string, object>([
      [PHOTO, { width: 4032, height: 3024, device: 'Fictional Cam 7' }],
      [CLIP, { durationSec: 125.5, width: 1920, height: 1080 }],
      [SONG, { durationSec: 3 }],
      [PAPER, { authors: 2 }]
    ])
  );
});

test('each file is asked about once, and an answer spelled in another case comes back to the path as asked', async () => {
  const asked: string[][][] = [];
  const other = 'C:\\Users\\ana\\Pictures\\pier.jpg';
  const details = await indexedDetails([PHOTO, other, PHOTO], {
    os: 'win32',
    query: async (batches) => {
      asked.push(batches);
      return [['FILE:C:/USERS/ANA/PICTURES/HARBOUR.JPG', null, 640, 480, null, null, null, null]];
    }
  });
  assert.deepEqual(asked, [[[PHOTO_URL, 'file:C:/Users/ana/Pictures/pier.jpg']]]);
  assert.deepEqual(details, new Map([[PHOTO, { width: 640, height: 480 }]]));
});

test('a file is asked by its URL with spaces and quotes kept as they are, and every spelling asked gets its answer', async () => {
  const trip = "C:\\Users\\ana\\Pictures\\Ana's Trip\\day 1.jpg";
  const sameTrip = "c:/users/ana/pictures/ana's trip/DAY 1.jpg";
  const atRoot = 'D:\\clip.mp4';
  const asked: string[][][] = [];
  const details = await indexedDetails([trip, sameTrip, atRoot], {
    os: 'win32',
    query: async (batches) => {
      asked.push(batches);
      return [
        ["file:C:/Users/ana/Pictures/ANA'S TRIP/day 1.jpg", null, 800, 600, null, null, null, null],
        ['file:D:/clip.mp4', 20_000_000, null, null, null, null, null, null]
      ];
    }
  });
  // The URL is the path with forward slashes, never percent-encoded: how the index keeps it.
  assert.deepEqual(asked, [
    [["file:C:/Users/ana/Pictures/Ana's Trip/day 1.jpg", 'file:D:/clip.mp4']]
  ]);
  assert.deepEqual(
    details,
    new Map<string, object>([
      [trip, { width: 800, height: 600 }],
      [sameTrip, { width: 800, height: 600 }],
      [atRoot, { durationSec: 2 }]
    ])
  );
});

test('only the files asked about go to the index, 50 to a query, however full their folder', async () => {
  const paths = Array.from({ length: 120 }, (_, i) => `C:\\Users\\ana\\Pictures\\shot ${i}.jpg`);
  const asked: string[][][] = [];
  await indexedDetails(paths, {
    os: 'win32',
    query: async (batches) => {
      asked.push(batches);
      return [];
    }
  });
  // One run, and no query past what the index takes (it refuses about 100 paths as too complex).
  assert.equal(asked.length, 1);
  assert.deepEqual(
    asked[0].map((b) => b.length),
    [50, 50, 20]
  );
  assert.deepEqual(
    asked[0].flat(),
    Array.from({ length: 120 }, (_, i) => `file:C:/Users/ana/Pictures/shot ${i}.jpg`)
  );
});

test('rows of another shape, half a size, zeros and files not asked about are left out', async () => {
  const details = await indexedDetails([PHOTO, CLIP], {
    os: 'win32',
    query: async () => [
      'not a row',
      [42, 1],
      [PHOTO_URL, 0, 4032, null, null, null, '', 0],
      [CLIP_URL, -5, null, null, 1920, null, null, null],
      ['file:C:/Users/ana/Pictures/elsewhere.jpg', null, 10, 10, null, null, null, null]
    ]
  });
  assert.deepEqual(
    details,
    new Map([
      [PHOTO, {}],
      [CLIP, {}]
    ])
  );
});

test('no answer from the index is null, so the caller can say why there are no details', async () => {
  assert.equal(await indexedDetails([PHOTO], { os: 'win32', query: async () => null }), null);
  assert.equal(await indexedDetails([PHOTO], { os: 'win32', query: async () => ({}) }), null);
});

test('off Windows the index is never asked and the answer is null', async () => {
  let asked = 0;
  const query = async () => {
    asked++;
    return [];
  };
  assert.equal(await indexedDetails([PHOTO], { os: 'darwin', query }), null);
  assert.equal(await indexedDetails([PHOTO], { os: 'linux', query }), null);
  assert.equal(asked, 0);
});

test(
  'on Windows the real query takes paths with quotes and brackets, in more than one query, and a folder outside the index gives no details',
  { skip: noIndex },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), "uuli-index-it's-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const names = ["ana's harbour.jpg", 'pier [2].jpg', '[draft] (1).docx'];
    for (let i = 0; names.length < 120; i++) names.push(`shot ${i}.jpg`);
    const files = names.map((n) => join(dir, n));
    for (const f of files) writeFileSync(f, 'fictional');
    assert.deepEqual(await indexedDetails(files), new Map());
  }
);

test(
  'on Windows a picture the index holds gets its details when asked by its path as on disk',
  { skip: 'skip' in picture ? picture.skip : false },
  async () => {
    assert.ok('path' in picture);
    const details = await indexedDetails([picture.path]);
    // A message of its own, so a failure never prints the person's real path.
    assert.ok(
      details?.get(picture.path)?.width,
      'the index gave no pixel size for its own picture'
    );
  }
);
