// An entirely synthetic Firefox profile. Keep the browser open in WAL mode
// through each read, including a visit imported from another device.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { mock, test } from 'node:test';
import type { AccessChoice } from '@uuli/contract';
import * as platform from '@uuli/platform';
import { useThrowawayHome } from './home.ts';

const home = join(
  useThrowawayHome('live-history-linux', { scan: true, closeMemory: true }),
  'home'
);
mock.module('@uuli/platform', {
  exports: {
    ...platform,
    os: 'linux',
    machine: 'computer',
    available: (id: platform.FeatureId, os: platform.Os = 'linux') => platform.available(id, os)
  }
});
const { memory } = await import('@uuli/memory');
const { readVisits } = await import('#lib/server/sources/visits.ts');
const { searchHistory } = await import('#lib/server/live/history.ts');
const { liveTools } = await import('#lib/server/live/turn.ts');

const on: AccessChoice = {
  sources: { browser: true },
  liveReads: true,
  aiReadsText: true,
  deep: { documents: false, searches: true, aiPrompts: false, fullDisk: false },
  folders: [],
  agent: { cli: 'claude' }
};

test('a chat and the Linux day agree about Firefox visits and respect permission changes', async (t) => {
  const dir = join(home, 'snap/firefox/common/.mozilla/firefox/abcd1234.default-release');
  mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(join(dir, 'places.sqlite'));
  t.after(() => db.close());
  db.exec(`pragma journal_mode=wal;
    create table moz_places(id integer primary key,url text,title text);
    create table moz_historyvisits(id integer primary key,place_id integer,visit_type integer,from_visit integer,visit_date integer,is_local integer);`);
  const now = new Date();
  for (const [i, title] of [
    'Orchard local',
    'Orchard synced',
    'Orchard redirect',
    'Orchard orchardist',
    'Orchard download'
  ].entries()) {
    db.prepare('insert into moz_places values (?, ?, ?)').run(
      i + 1,
      `https://garden.example/pages/${i}`,
      title
    );
    db.prepare('insert into moz_historyvisits values (?, ?, ?, ?, ?, ?)').run(
      i + 1,
      i + 1,
      [1, 1, 2, 5, 7][i],
      i === 3 ? 3 : 0,
      (now.getTime() - (i + 1) * 60000) * 1000 + 143,
      i === 1 ? 0 : 1
    );
  }
  const mem = await memory();
  await mem.setSetting('access', on);
  const since = new Date(now.getTime() - 86400000);
  const watched = await readVisits(home, since, { titles: true });
  assert.deepEqual(watched.missed, []);
  assert.deepEqual(watched.visits.map((v) => v.title).sort(), [
    'Orchard local',
    'Orchard orchardist'
  ]);
  assert.deepEqual(
    (await readVisits(home, since, { titles: false })).visits.map((v) => v.title),
    ['', '']
  );
  assert.equal(liveTools(on)?.history, true);
  const r = await searchHistory({ words: 'orchard' }, on, now);
  assert.equal(r.lines.length, 2, JSON.stringify(r));
  assert.match(JSON.stringify(r.lines), /Orchard local/);
  assert.match(JSON.stringify(r.lines), /Orchard orchardist/);
  assert.doesNotMatch(JSON.stringify(r.lines), /synced|redirect|download/);
  for (const off of [
    { ...on, sources: {} },
    { ...on, sources: { browser: false } },
    { ...on, deep: { ...on.deep!, searches: false } },
    { ...on, liveReads: false },
    { ...on, privateMode: true },
    { ...on, aiReadsText: false }
  ]) {
    assert.ok(!liveTools(off)?.history);
    await mem.setSetting('access', off);
    const refused = await searchHistory({ words: 'orchard' }, on, now);
    assert.deepEqual(refused.lines, []);
    assert.match(refused.notes.join(' '), /history is off/);
  }
});

test('Snap Chromium history reaches the watcher and authorized history search', async (t) => {
  const dir = join(home, 'snap/chromium/common/chromium/Default');
  mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(join(dir, 'History'));
  t.after(() => db.close());
  const now = new Date();
  db.exec(
    "pragma journal_mode=WAL;create table urls(id integer primary key,url text,title text);create table visits(id integer primary key,url integer,visit_time integer,transition integer);insert into urls values(1,'https://fixture.test/fruit','Clementines');"
  );
  db.prepare('insert into visits values(1,1,?,536870913)').run(
    (Math.floor(now.getTime() / 1000) + 11644473600 - 20) * 1000000
  );
  const since = new Date(now.getTime() - 60000);
  assert.ok(
    (await readVisits(home, since, { titles: true })).visits.some((v) => v.title === 'Clementines')
  );
  assert.ok(
    !(await readVisits(home, since, { titles: false })).visits.some(
      (v) => v.title === 'Clementines'
    )
  );
  await (await memory()).setSetting('access', on);
  const result = await searchHistory({ words: 'Clementines' }, on, now);
  assert.match(JSON.stringify(result.lines), /Clementines/);
});
