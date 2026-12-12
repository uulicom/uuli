import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, utimesSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import type { RawItem } from '@uuli/contract';
import {
  abletonSets,
  afterEffectsMru,
  auditionMru,
  blenderRecentFiles,
  creativeItems,
  figmaTabs,
  lightroomCatalogs,
  monthKeys,
  photoshopMru,
  premiereMru,
  workFromTimes,
  type FileLister
} from '../src/scanners/creative.ts';
import { ctxFor, sqlite, tempHome } from './helpers.ts';

const NOW = new Date('2026-11-18T12:00:00Z');
const DAY = 86_400_000;
let home: string;
let cleanup: () => void;

/** Photoshop's descriptor lists: MRUP paths as UTF-16 big-endian TEXT, MRUD times as longs. */
function photoshopPrefs(entries: [string, number][]): Buffer {
  const parts: Buffer[] = [Buffer.from('junk before the lists', 'latin1')];
  const count = Buffer.alloc(4);
  count.writeUInt32BE(entries.length);
  parts.push(Buffer.from('\0\0\0\0MRUPVlLs', 'latin1'), count);
  for (const [path] of entries) {
    const text = Buffer.from(path + '\0', 'utf16le').swap16();
    const head = Buffer.alloc(8);
    head.write('TEXT', 0, 'latin1');
    head.writeUInt32BE(text.length / 2, 4);
    parts.push(head, text);
  }
  parts.push(Buffer.from('\0\0\0\0MRUDVlLs', 'latin1'), count);
  for (const [, secs] of entries) {
    const b = Buffer.alloc(8);
    b.write('long', 0, 'latin1');
    b.writeUInt32BE(secs, 4);
    parts.push(b);
  }
  return Buffer.concat(parts);
}

const secs = (d: Date) => Math.floor(d.getTime() / 1000);

before(() => {
  ({ home, cleanup } = tempHome());
  const prefs = join(home, 'Library', 'Preferences');
  const ps = join(prefs, 'Adobe Photoshop 2026 Settings');
  mkdirSync(ps, { recursive: true });
  writeFileSync(
    join(ps, 'MachinePrefs.psp'),
    photoshopPrefs([
      // At local noon, so the day the scanner names is the same in any time zone.
      [`${home}/Pictures/Poster Draft.psd`, secs(new Date(2026, 10, 16, 12))],
      [`${home}/Pictures/Logo Mark.psd`, secs(new Date(NOW.getTime() - 40 * DAY))]
    ])
  );
  const ai = join(prefs, 'Adobe Illustrator 31 Settings', 'en_US');
  mkdirSync(ai, { recursive: true });
  sqlite(
    join(ai, 'RecentDataCache.log'),
    `create table RecentThumbnailDataGroup (PROP_NAME text primary key, PROP_TYPE smallint, PROP_VALUE text);
     insert into RecentThumbnailDataGroup values ('${home}/Desktop/Badge.ai', 0, 'thumbnail bytes'), ('/Volumes/Work/Map.svg', 0, '');`
  );
  const pr = join(home, 'Documents', 'Adobe', 'Premiere Pro', '27.0', 'Profile-someone');
  mkdirSync(pr, { recursive: true });
  writeFileSync(
    join(pr, 'Adobe Premiere Pro Prefs'),
    `<?xml version="1.0"?><PremiereData><BE.Prefs.MRU.Document.0>${home}/Movies/Trail &amp; River.prproj</BE.Prefs.MRU.Document.0><BE.Prefs.MRU.Document.Date.0>${new Date(2026, 10, 13, 12, 21, 35).toISOString()}</BE.Prefs.MRU.Document.Date.0><BE.Prefs.MRU.Document.Size.0>1234</BE.Prefs.MRU.Document.Size.0></PremiereData>`
  );
  const blender = join(home, 'Library', 'Application Support', 'Blender', '4.2', 'config');
  mkdirSync(blender, { recursive: true });
  writeFileSync(
    join(blender, 'recent-files.txt'),
    `${home}/3d/Lamp.blend\n${home}/3d/Chair.blend\n`
  );

  // Work files: two .psd this month and last, one a year and a half old; one .blend.
  const pics = join(home, 'Pictures');
  mkdirSync(pics, { recursive: true });
  const touch = (path: string, at: Date) => {
    writeFileSync(path, '');
    utimesSync(path, at, at);
  };
  touch(join(pics, 'a.psd'), new Date(NOW.getTime() - 3 * DAY));
  touch(join(pics, 'b.PSD'), new Date('2026-10-05T12:00:00Z'));
  touch(join(pics, 'c.psd'), new Date('2025-05-01T12:00:00Z'));
  mkdirSync(join(pics, 'node_modules'), { recursive: true });
  touch(join(pics, 'node_modules', 'd.psd'), new Date(NOW.getTime() - DAY));
  touch(join(pics, 'e.blend'), new Date(NOW.getTime() - 10 * DAY));
});

after(() => cleanup());

/** Lists files by extension under the scopes with a plain walk, standing in for Spotlight. */
const walkLister: FileLister = async (exts, scopes) => {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (exts.includes(extname(e.name).slice(1).toLowerCase())) out.push(p);
    }
  };
  for (const s of scopes) walk(s);
  return out;
};

const app = (label: string, uses: number, lastUsed: string | null): RawItem => ({
  source: 'apps',
  kind: 'app',
  key: label,
  label,
  text: '',
  weight: uses,
  facts: { uses, lastUsed, unused: false, category: null }
});

test('recent lists: Photoshop, Premiere, After Effects, Audition, Lightroom, Blender, Ableton, Figma', () => {
  const ps = photoshopMru(photoshopPrefs([['/Users/x/Art/One.psd', 1_790_000_000]]));
  assert.deepEqual(ps, [{ name: 'One', at: new Date(1_790_000_000_000).toISOString() }]);
  assert.deepEqual(photoshopMru(Buffer.from('nothing here')), []);
  assert.deepEqual(
    premiereMru(
      '<BE.Prefs.MRU.Document.1>/a/Second.prproj</BE.Prefs.MRU.Document.1><BE.Prefs.MRU.Document.0>/a/First.prproj</BE.Prefs.MRU.Document.0><BE.Prefs.MRU.Document.Date.0>2026-01-02T03:04:05Z</BE.Prefs.MRU.Document.Date.0>'
    ),
    [
      { name: 'First', at: '2026-01-02T03:04:05.000Z' },
      { name: 'Second', at: undefined }
    ]
  );
  assert.deepEqual(
    afterEffectsMru(
      '["Most Recently Used (MRU) Search v2"]\n\t"MRU Project Path ID # 0, File Path" = "/Users/x/Titles.aep"\n'
    ),
    [{ name: 'Titles' }]
  );
  assert.deepEqual(
    auditionMru(
      '<Section label="Other"><KeyVal Key="Path" Type="string">/not/this.wav</KeyVal></Section><Section label="OpenRecent"><KeyVal Key="FileCount" Type="uint32">1</KeyVal><Section label="RecentFile1"><KeyVal Key="HandlerID" Type="string">x</KeyVal><KeyVal Key="Path" Type="string">/Users/x/Voice Take.sesx</KeyVal></Section></Section>'
    ),
    [{ name: 'Voice Take' }]
  );
  assert.deepEqual(
    lightroomCatalogs('recentLibraries20 = {\n"/Users/x/Pictures/Lightroom/Main.lrcat",\n}'),
    [{ name: 'Main' }]
  );
  assert.deepEqual(blenderRecentFiles('/a/Lamp.blend\n\n/b/Chair.blend\n'), [
    { name: 'Lamp' },
    { name: 'Chair' }
  ]);
  // Ableton keeps UTF-16 paths in a binary file, at either byte alignment.
  const cfg = Buffer.concat([
    Buffer.from([1, 2, 3]),
    Buffer.from('/Users/x/Music/Groove Set.als', 'utf16le'),
    Buffer.from([0, 0])
  ]);
  assert.deepEqual(abletonSets(cfg), [{ name: 'Groove Set' }]);
  assert.deepEqual(
    figmaTabs(
      JSON.stringify({
        windows: [
          {
            tabs: [
              { title: 'Brand Kit – Figma', url: 'https://www.figma.com/design/abc/Brand-Kit' },
              { title: 'Docs', url: 'https://example.com' }
            ]
          }
        ]
      })
    ),
    [{ name: 'Brand Kit' }]
  );
});

test('work per format: files per month for 12 months, 90 and 30 days, active weeks', () => {
  assert.deepEqual(monthKeys(NOW, 3), ['m2026-11', 'm2026-10', 'm2026-09']);
  const w = workFromTimes(
    [
      // Local noon, so the newest file's day is the same in any time zone.
      new Date(2026, 10, 17, 12).getTime(),
      NOW.getTime() - 8 * DAY,
      NOW.getTime() - 60 * DAY,
      Date.parse('2024-01-01')
    ],
    NOW
  );
  assert.equal(w.files, 4);
  assert.equal(w.files12m, 3);
  assert.equal(w.files90d, 3);
  assert.equal(w.files30d, 2);
  assert.equal(w.weeks13, 3);
  assert.equal(w.months['m2026-11'], 2);
  assert.equal(w.months['m2026-09'], 1);
  assert.equal(Object.keys(w.months).length, 12);
  assert.equal(w.last, '2026-11-17');
});

test('creative items: apps by real use, their recent projects by name, work by month', async () => {
  const logs: string[] = [];
  const ctx = { ...ctxFor(home, [join(home, 'Documents')], NOW), log: (m: string) => logs.push(m) };
  const apps = [
    app('Adobe Photoshop 2026', 200, '2026-11-10'),
    app('Adobe Photoshop 2027', 57, '2026-11-15'),
    app('Adobe Illustrator 2027', 60, null),
    app('Adobe Premiere Pro 2027', 61, '2026-11-13'),
    app('Blender', 4, '2026-10-01'),
    app('Bambu Studio', 9, '2026-11-01'),
    app('Calculator', 900, '2026-11-18')
  ];
  const bambuRecent: RawItem = {
    source: 'apps',
    kind: 'recent-project',
    key: 'bambu:Bracket',
    label: 'Bracket',
    text: '',
    weight: 1,
    facts: { app: 'Bambu Studio' }
  };
  const items = await creativeItems(ctx, [...apps, bambuRecent], { lister: walkLister });
  const byKey = (kind: string, key: string) => items.find((i) => i.kind === kind && i.key === key);

  const ps = byKey('creative-app', 'photoshop');
  assert.equal(ps?.weight, 257, 'two installed versions count as one app');
  assert.deepEqual(
    [
      ps?.facts?.uses,
      ps?.facts?.recentCount,
      ps?.facts?.lastUsed,
      ps?.facts?.filesLast90d,
      ps?.facts?.versions
    ],
    [257, 2, '2026-11-16', 2, 2]
  );
  assert.equal(byKey('creative-app', 'illustrator')?.facts?.recentCount, 2);
  assert.equal(byKey('creative-app', 'premiere')?.facts?.recentCount, 1);
  assert.equal(byKey('creative-app', 'blender')?.facts?.recentCount, 2);
  assert.equal(
    byKey('creative-app', 'bambu')?.facts?.recentCount,
    1,
    'counted from the apps items, not repeated'
  );
  assert.ok(!items.some((i) => i.label === 'Calculator'));

  const recent = items.filter((i) => i.kind === 'creative-recent');
  assert.deepEqual(recent.map((i) => i.label).sort(), [
    'Badge',
    'Chair',
    'Lamp',
    'Logo Mark',
    'Map',
    'Poster Draft',
    'Trail & River'
  ]);
  assert.ok(byKey('creative-recent', 'photoshop:Poster Draft')?.tokens?.includes('photoshop'));
  assert.equal(byKey('creative-recent', 'premiere:Trail & River')?.facts?.opened, '2026-11-13');
  assert.ok(
    !recent.some((i) => i.key.startsWith('bambu:')),
    'Bambu names already came from recents.ts'
  );

  const psd = byKey('creative-work', 'photoshop');
  assert.deepEqual(
    [
      psd?.facts?.files,
      psd?.facts?.files12m,
      psd?.facts?.['m2026-11'],
      psd?.facts?.['m2026-10'],
      psd?.facts?.apps
    ],
    [3, 2, 1, 1, 'Photoshop'],
    'node_modules is left out; the old file counts only in the total'
  );
  assert.equal(byKey('creative-work', 'blender')?.facts?.files30d, 1);
  assert.ok(!byKey('creative-work', 'video'), 'a format with no files gives no item');

  // Names only: no path, inside home or out, reaches an item.
  const all = JSON.stringify(items);
  assert.ok(!all.includes(home));
  assert.ok(!all.includes('/Volumes'));
  assert.ok(logs.some((l) => /^Creative: 5 apps/.test(l)));
});

test('Premiere recents wait for Documents to be picked, since macOS guards it', async () => {
  const logs: string[] = [];
  const ctx = { ...ctxFor(home, [], NOW), log: (m: string) => logs.push(m) };
  const items = await creativeItems(ctx, [app('Adobe Premiere Pro 2027', 1, null)], {
    lister: async () => []
  });
  assert.equal(items.find((i) => i.key === 'premiere')?.facts?.recentCount, 0);
  assert.ok(logs.includes('Premiere Pro recents skipped (Documents not picked)'));
});
