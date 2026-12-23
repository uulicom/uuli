// The parts of a person's life (2026-12-04, docs/decisions/2026-12-04_uuli-finds-the-parts-of-your-life.md):
// candidates from facts the Mac records, names merged, two kinds of signal to confirm one; the AI
// names them from a closed list; the person's choices outlive a new suggestion; a chat says what
// each uses and remembers what the person settles; where they are sets the money. Every person,
// company and address here is invented.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, beforeEach, test } from 'node:test';
import type { AccessChoice } from '@uuli/contract';

const root = mkdtempSync(join(tmpdir(), 'uuli-life-'));
const savedEnv = { HOME: process.env.HOME, UULI_HOME: process.env.UULI_HOME };
process.env.HOME = join(root, 'home');
process.env.UULI_HOME = join(root, 'uuli');
process.env.UULI_NO_WATCH = '1';
process.env.UULI_TIME_ZONE = 'America/Chicago';
mkdirSync(process.env.HOME, { recursive: true });
after(() => {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  delete process.env.UULI_TIME_ZONE;
  rmSync(root, { recursive: true, force: true });
});

const { memory } = await import('@uuli/memory');
const { useEmbedder } = await import('@uuli/models');
useEmbedder(async (texts) =>
  texts.map((_, i) => Array.from({ length: 384 }, (_, d) => (d === i % 384 ? 1 : 0)))
);
const { nameKey, sameKey, isOwnName } = await import('../src/lib/server/life/keys.ts');
const { findCandidates } = await import('../src/lib/server/life/candidates.ts');
const { checkSaid, suggestBuckets } = await import('../src/lib/server/life/suggest.ts');
const {
  arrange,
  bucketNamed,
  choose,
  editMember,
  lifeBuckets,
  bucketLine,
  makeBucket,
  moveMember,
  place,
  unmakeBucket
} = await import('../src/lib/server/life/store.ts');
const { setBucketUse } = await import('../src/lib/server/life/picks.ts');
const { moneyOf, noteZone, whereNow, zoneCity, zoneCountry } =
  await import('../src/lib/server/life/place.ts');
const { recall } = await import('../src/lib/server/recall/index.ts');
const { recallParts } = await import('../src/lib/server/recall/prompt.ts');
const { openGate } = await import('../src/lib/server/gate/index.ts');

/** What recall sends for a question on this exit, as its gate seals it. */
async function promptFor(question: string, exit: 'chat' | 'mcp:who_am_i' = 'chat') {
  const gate = await openGate(exit);
  const r = await recall({ question, purpose: exit, budget: 8000 }, { gate });
  return (await gate.seal({ system: [], prompt: recallParts(r) })).prompt.text;
}
const { useCliRunner } = await import('../src/lib/server/ai/run.ts');
const { fakeCli } = await import('./fake-cli.ts');

const mem = await memory();
const agent = { cli: 'claude' as const, profileDir: join(root, 'login') };
mkdirSync(agent.profileDir, { recursive: true });

/** Robin Vale's Mac: Harbor Robotics at work, a brand of their own, home in Maple Falls. */
async function seed(): Promise<void> {
  const item = (id: string, source: string, kind: string, label: string, extra = {}) => ({
    id,
    type: 'item' as const,
    source: source as 'git',
    kind,
    label,
    ...extra
  });
  await mem.upsertNodes([
    item('i:id', 'system', 'identity', 'Robin Vale', {
      key: 'account-name',
      facts: { fullName: 'Robin Vale', firstName: 'Robin' }
    }),
    item('i:r1', 'git', 'repo', 'tidewatch', {
      key: '~/code/harbor/tidewatch',
      weight: 40,
      facts: { commits90d: 40, owner: 'Harbor-Robotics', host: 'github.com' }
    }),
    item('i:r2', 'git', 'repo', 'dockside', {
      key: '~/code/harbor/dockside',
      weight: 12,
      facts: { commits90d: 12, owner: 'Harbor-Robotics', host: 'github.com' }
    }),
    item('i:r3', 'git', 'repo', 'robinvale.studio', {
      key: '~/code/robinvale/site',
      weight: 9,
      facts: { commits90d: 9, owner: 'robinvale', host: 'github.com' }
    }),
    // A stranger's repo cloned once: says nothing about Robin's life.
    item('i:r4', 'git', 'repo', 'tensor-toys', {
      key: '~/code/tensor-toys',
      facts: { commits90d: 0, owner: 'someone-else', host: 'github.com' }
    }),
    item('i:w1', 'apps', 'workspace', 'Harbor Robotics', { key: 'slack:Harbor Robotics' }),
    item('i:p1', 'browser', 'browser-profile', 'Personal', {
      key: 'chrome:Default',
      facts: {
        browser: 'Chrome',
        account: 'robin.vale@gmail.com',
        domain: 'gmail.com',
        minutes30d: 300
      }
    }),
    item('i:p2', 'browser', 'browser-profile', 'robin@harborrobotics.example', {
      key: 'chrome:Profile 1',
      facts: {
        browser: 'Chrome',
        account: 'robin@harborrobotics.example',
        domain: 'harborrobotics.example',
        minutes30d: 900
      }
    }),
    item('i:c1', 'calendar', 'calendar', 'Family', { key: 'Family', facts: { account: 'iCloud' } }),
    item('i:c2', 'calendar', 'calendar', 'Birthdays', { key: 'Birthdays' }),
    item('i:a1', 'system', 'place', 'Home', {
      key: 'card:home:maple falls',
      facts: {
        label: 'Home',
        line: '12 Cedar Lane, Maple Falls, MN 55001, United States',
        city: 'Maple Falls',
        region: 'MN',
        country: 'United States',
        countryCode: 'us'
      }
    }),
    item('i:a2', 'system', 'place', 'Work', {
      key: 'card:work:duluth',
      facts: {
        label: 'Work',
        line: '400 Pier Road, Duluth, MN 55802, United States',
        city: 'Duluth',
        region: 'MN',
        country: 'United States',
        countryCode: 'us'
      }
    }),
    { id: 'e:tidewatch', type: 'entity', label: 'tidewatch', facts: { items: 6 } },
    {
      id: 't:1',
      type: 'topic',
      label: 'Tidewatch sonar tuning',
      tokens: ['sonar', 'tidewatch', 'buoy'],
      facts: { size: 50 }
    }
  ]);
}

beforeEach(async () => {
  useCliRunner(null);
  await mem.db.query('delete from nodes');
  await mem.setSetting('life-buckets', null);
  await mem.setSetting('life-bucket-choices', null);
  await mem.setSetting('life-placements', null);
  await mem.setSetting('life-made-buckets', null);
  await mem.setSetting('life-member-edits', null);
  await mem.setSetting('zones-seen', null);
  await mem.setSetting('access', {
    aiReadsText: true,
    sources: {},
    folders: [],
    agent
  } satisfies AccessChoice);
});

test('names said differently come to one key; their own name is theirs', () => {
  assert.equal(nameKey('Harbor-Robotics'), 'harborrobotics');
  assert.equal(nameKey('Harbor Robotics'), 'harborrobotics');
  assert.equal(nameKey('harborrobotics.example'), 'harborrobotics');
  assert.equal(nameKey('robin@harborrobotics.example'), 'harborrobotics');
  assert.equal(nameKey('robin.vale@gmail.com'), 'home');
  assert.equal(nameKey("Kit's Work Slack"), 'kit');
  assert.ok(sameKey('kitb', 'kitbanner'));
  assert.ok(!sameKey('kit', 'kitbanner'), 'three letters are too few to join');
  assert.ok(isOwnName('robinvale', 'Robin Vale'));
  assert.ok(isOwnName('robvale', 'Robin Vale'));
  assert.ok(!isOwnName('vale', 'Robin Vale'));
});

test('candidates come from the facts, merged by name, confirmed by two kinds of signal', async () => {
  await seed();
  const { candidates, places } = await findCandidates();
  const byId = new Map(candidates.map((c) => [c.id, c]));
  const harbor = byId.get('harborrobotics')!;
  assert.ok(harbor.confirmed);
  assert.deepEqual(
    [...new Set(harbor.signals.map((s) => s.kind))].sort(),
    ['account', 'code', 'folder', 'topic', 'workspace'].filter((k) =>
      harbor.signals.some((s) => s.kind === k)
    )
  );
  assert.ok(
    ['code', 'workspace', 'account'].every((k) => harbor.signals.some((s) => s.kind === k))
  );
  assert.ok(harbor.members.some((m) => m.kind === 'repo' && m.label === 'tidewatch'));
  assert.ok(harbor.members.some((m) => m.kind === 'thing' && m.label === 'tidewatch'));
  assert.ok(harbor.members.some((m) => m.kind === 'topic' && m.label === 'Tidewatch sonar tuning'));

  const home = byId.get('home')!;
  assert.ok(home.confirmed && home.home);
  assert.ok(home.members.some((m) => m.kind === 'calendar' && m.label === 'Family'));
  assert.ok(!home.members.some((m) => m.label === 'Birthdays'), 'a calendar every Mac has');
  assert.ok(home.members.some((m) => m.kind === 'place' && m.detail?.includes('Cedar Lane')));

  assert.ok(byId.get('own')?.own, 'their own name is their own brand');
  assert.ok(!byId.has('someoneelse'), "one stranger's repo is no part of their life");
  assert.equal(places.length, 2);
});

test("the AI names them from the list only; the person's choices outlive a new suggestion", async () => {
  await seed();
  const answer = {
    buckets: [
      {
        name: 'Home',
        kind: 'home',
        about: 'Family life in Maple Falls.',
        from: ['home'],
        place: 'place:1',
        money: 'usd'
      },
      {
        name: 'Harbor Robotics',
        kind: 'work',
        about: 'Where Robin builds sonar buoys.',
        from: ['harborrobotics', 'made-up-id'],
        place: 'place:2',
        money: 'USD'
      },
      {
        name: 'Invented',
        kind: 'work',
        about: 'Not on the list.',
        from: ['nope'],
        place: 'none',
        money: 'EUR'
      }
    ]
  };
  const fake = fakeCli(() => ({ value: answer }));
  useCliRunner(fake.runner);
  const s = await suggestBuckets(agent);
  assert.equal(s.by, 'ai');
  assert.deepEqual(
    s.buckets.map((b) => [b.id, b.from, b.place ?? null, b.money ?? null]),
    [
      ['home', ['home'], 'place:1', 'USD'],
      ['harborrobotics', ['harborrobotics'], 'place:2', 'USD']
    ]
  );
  // The prompt names people by role, places by city, never a street.
  assert.ok(!fake.runs[0].input.includes('Cedar Lane'));
  assert.match(fake.runs[0].input, /their Home address, in Maple Falls/);

  const harbor = (await lifeBuckets()).find((b) => b.id === 'harborrobotics')!;
  assert.equal(harbor.uses.address?.line, '400 Pier Road, Duluth, MN 55802, United States');
  assert.equal(harbor.uses.account, 'robin@harborrobotics.example');

  await choose('harborrobotics', { status: 'kept', name: 'Harbor', calendar: 'Harbor team' });
  await choose('home', { status: 'dropped' });
  await suggestBuckets(agent);
  const after = await lifeBuckets();
  const h = after.find((b) => b.id === 'harborrobotics')!;
  assert.equal(h.name, 'Harbor');
  assert.equal(h.status, 'kept');
  assert.equal(h.uses.calendar, 'Harbor team');
  assert.deepEqual(h.set, ['calendar']);
  assert.equal(after.at(-1)?.status, 'dropped', 'not a bucket stays so, and goes last');
});

test('without an AI, Uuli suggests the confirmed candidates itself', async () => {
  await seed();
  const s = await suggestBuckets(null);
  assert.equal(s.by, 'uuli');
  const ids = s.buckets.map((b) => b.id);
  assert.ok(ids.includes('home') && ids.includes('harborrobotics'));
  assert.equal(s.buckets.find((b) => b.id === 'home')?.place, 'place:1');
  assert.equal(s.buckets.find((b) => b.id === 'harborrobotics')?.place, 'place:2');
});

test('checkSaid keeps each candidate in one bucket and a money code only', async () => {
  await seed();
  const f = await findCandidates();
  const got = checkSaid(
    [
      {
        name: 'A',
        kind: 'work',
        about: '',
        from: ['harborrobotics'],
        place: 'none',
        money: 'dollars'
      },
      {
        name: 'B',
        kind: 'nonsense',
        about: '',
        from: ['harborrobotics', 'home'],
        place: 'place:9',
        money: 'inr'
      }
    ],
    f
  );
  assert.deepEqual(
    got.map((b) => [b.name, b.from, b.kind, b.money ?? null, b.place ?? null]),
    [
      ['A', ['harborrobotics'], 'work', null, null],
      ['B', ['home'], 'other', 'INR', null]
    ]
  );
});

test('a chat hears each bucket and what it uses, and remembers what the person settles', async () => {
  await seed();
  useCliRunner(fakeCli(() => ({ value: { buckets: [] } })).runner);
  await suggestBuckets(null);
  const text = await promptFor('put the buoy review on my calendar');
  assert.match(text, /Their buckets/);
  assert.match(text, /Harbor Robotics \(work\):.*account: robin@harborrobotics\.example/);
  assert.match(text, /Where they are now: Chicago time/);
  assert.match(text, /Harbor Robotics uses this address \(Work\): 400 Pier Road/);
  assert.doesNotMatch(await promptFor('buoy review', 'mcp:who_am_i'), /Their buckets/);

  // The AI keeps a pick with set_bucket_use, by the bucket's id, on the user's own words.
  const typed = 'Harbor stuff goes on the Harbor team calendar, in dollars';
  const turn = { lines: [], line: null, typed: () => typed };
  const because = 'Harbor stuff goes on the Harbor team calendar';
  const picked = await setBucketUse(turn, {
    bucket: 'harborrobotics',
    calendar: 'Harbor team',
    money: 'usd',
    because
  });
  assert.ok(picked.kept, picked.said);
  const harbor = (await lifeBuckets()).find((b) => b.id === 'harborrobotics')!;
  assert.equal(harbor.uses.calendar, 'Harbor team');
  assert.equal(harbor.uses.money, 'USD');
  assert.match(bucketLine(harbor), /calendar: Harbor team/);
  const none = await setBucketUse(turn, { bucket: 'no-such-part', calendar: 'x', because });
  assert.equal(none.kept, false);
});

test('clock offsets on Windows have the opposite sign to the Etc/GMT identifier', () => {
  assert.equal(zoneCity('Etc/GMT+8'), 'UTC-8');
  assert.equal(zoneCity('Etc/GMT-11'), 'UTC+11');
  assert.equal(zoneCity('America/Los_Angeles'), 'Los Angeles');
  assert.equal(zoneCity('UTC'), 'UTC');
});

test('where they are: home is the zone seen most, away is another country, with its money', async () => {
  assert.equal(zoneCountry('Asia/Kolkata'), 'IN');
  assert.equal(moneyOf('IN'), 'INR');
  for (const d of [1, 2, 3, 4]) await noteZone(new Date(2026, 10, d, 12), 'America/Chicago');
  await noteZone(new Date(2026, 10, 20, 12), 'Asia/Kolkata');
  const home = await whereNow(new Date(), 'America/Chicago');
  assert.equal(home.away, false);
  assert.equal(home.money, 'USD');
  const away = await whereNow(new Date(), 'Asia/Kolkata');
  assert.equal(away.away, true);
  assert.equal(away.money, 'INR');
  assert.equal(away.homeMoney, 'USD');
  // The next zone over at home is not away.
  assert.equal((await whereNow(new Date(), 'America/Denver')).away, false);
});

test('the person reorganises: a source moves in, splits out, a bucket sits inside another', async () => {
  await seed();
  await suggestBuckets(null);
  const get = async (id: string) => (await lifeBuckets()).find((b) => b.id === id);
  assert.equal(await get('own'), undefined, 'one signal: not suggested on its own');

  // Robin's brand goes with Harbor: everything it holds is Harbor's now, and says where it came from.
  await place('own', { with: 'harborrobotics' });
  let harbor = (await get('harborrobotics'))!;
  assert.deepEqual(
    harbor.sources.map((x) => [x.id, x.moved ?? null]),
    [
      ['harborrobotics', null],
      ['own', 'with']
    ]
  );
  const site = harbor.members.find((m) => m.label === 'robinvale.studio')!;
  assert.equal(site.from, 'own');

  // Then its own bucket instead, inside Harbor: it uses Harbor's account and address.
  await place('own', { alone: true });
  await choose('own', { under: 'harborrobotics', name: 'Vale Studio' });
  const brand = (await get('own'))!;
  harbor = (await get('harborrobotics'))!;
  assert.ok(!harbor.sources.some((x) => x.id === 'own'));
  assert.equal(brand.parent, 'harborrobotics');
  assert.equal(brand.uses.account, 'robin@harborrobotics.example');
  assert.deepEqual(brand.inherited.sort(), ['account', 'address', 'money']);
  assert.match(bucketLine(brand, undefined, 'Harbor Robotics'), /part of Harbor Robotics/);

  // A rename keeps the old name: what was said under it still finds the bucket.
  await choose('own', { name: 'Vale & Co' });
  assert.deepEqual((await get('own'))!.aka, ['Vale Studio', 'Robin Vale']);
  assert.equal((await bucketNamed('Vale Studio'))?.id, 'own');

  // A new suggestion keeps every move, and the AI is told what was decided.
  const fake = fakeCli(() => ({ value: { buckets: [] } }));
  useCliRunner(fake.runner);
  await suggestBuckets(agent);
  assert.match(fake.runs[0].input, /own is a bucket of its own/);
  // Sent through the gate of its own way out, recorded first in What left this Mac.
  assert.equal((await mem.egress({ limit: 1 }))[0]?.purpose, 'buckets');
  assert.equal((await get('own'))?.parent, 'harborrobotics');
  assert.equal((await get('own'))?.name, 'Vale & Co');

  // Undo: back where it was suggested.
  await place('own', null);
  assert.equal(await get('own'), undefined);
});

test('arrange: moves apply in order, an emptied bucket goes, a loop of parents is refused', async () => {
  await seed();
  const s = await suggestBuckets(null);
  const got = arrange(s, {
    harborrobotics: { with: 'home', at: '2026-12-05T01:00:00Z' },
    own: { alone: true, at: '2026-12-05T02:00:00Z' }
  });
  assert.deepEqual(
    got.map((b) => [b.id, b.from]),
    [
      ['home', ['home', 'harborrobotics']],
      ['own', ['own']]
    ]
  );
  // Two buckets put inside each other: only the first holds.
  await place('own', { alone: true });
  await choose('own', { under: 'harborrobotics' });
  await choose('harborrobotics', { under: 'own' });
  const all = await lifeBuckets();
  const parents = all.filter((b) => b.parent).map((b) => b.id);
  assert.equal(parents.length, 1);
});

test('the buckets call names the topics too; a topic with no one thread keeps no name', async () => {
  await seed();
  await mem.upsertNodes([
    { id: 't:2', type: 'topic', label: 'lol, sorry, going', tokens: ['lol'], facts: { size: 40 } }
  ]);
  const fake = fakeCli(() => ({
    value: {
      buckets: [],
      topics: [
        { id: '1', name: 'Tidewatch sonar buoys', area: 'projects' },
        { id: '2', name: '', area: 'people' }
      ]
    }
  }));
  useCliRunner(fake.runner);
  await suggestBuckets(agent);
  assert.match(fake.runs[0].input, /topic 1: /);
  const label = async (id: string) =>
    (await mem.db.query<{ label: string }>(`select label from nodes where id = $1`, [id])).rows[0]
      .label;
  assert.equal(await label('t:1'), 'Tidewatch sonar buoys');
  assert.equal(await label('t:2'), 'lol');

  // Named before, now housekeeping: it goes back to its keywords, and Memory shows nothing for it.
  await mem.db.query(
    `update nodes set label = 'Merging branches into main', tokens = $1 where id = 't:1'`,
    [['merge', 'main', 'branch']]
  );
  useCliRunner(
    fakeCli(() => ({ value: { buckets: [], topics: [{ id: '1', name: '', area: 'projects' }] } }))
      .runner
  );
  await suggestBuckets(agent);
  assert.equal(await label('t:1'), 'merge, main, branch');
  const { presentable } = await import('../src/lib/server/presentable.ts');
  assert.equal(presentable({ type: 'topic', label: 'merge, main, branch' }), false);
  assert.equal(presentable({ type: 'topic', label: 'lol', facts: { unnamed: true } }), false);
  assert.equal(presentable({ type: 'topic', label: 'Tidewatch sonar buoys' }), true);
  assert.equal(presentable({ type: 'entity', label: 'time', facts: { kind: 'tool' } }), false);
  assert.equal(presentable({ type: 'entity', label: 'tidewatch', facts: { kind: 'tool' } }), true);
  assert.equal(presentable({ type: 'entity', label: 'path', facts: { kind: 'project' } }), false);
});

test('a bucket of their own: Friends, with people put in by hand, its calendar, and a chat that knows', async () => {
  await seed();
  await suggestBuckets(null);
  const friends = await makeBucket('Friends', 'community', 'The people I see outside work.');
  assert.equal(friends.id, 'mine:friends');
  for (const label of ['Sam Okoro', 'Lea Brandt', 'Ivo Marsh'])
    await editMember(friends.id, { kind: 'person', label, weight: 0 }, 'add');
  await choose(friends.id, { calendar: 'Friends' });
  // Put in by hand, the Family calendar leaves Home for Friends.
  await editMember(friends.id, { kind: 'calendar', label: 'Family', weight: 0 }, 'add');
  const all = await lifeBuckets();
  const f = all.find((b) => b.id === friends.id)!;
  assert.equal(f.custom, true);
  assert.equal(f.status, 'kept');
  assert.deepEqual(
    f.members.filter((m) => m.kind === 'person').map((m) => [m.label, m.by]),
    [
      ['Sam Okoro', 'you'],
      ['Lea Brandt', 'you'],
      ['Ivo Marsh', 'you']
    ]
  );
  assert.equal(f.uses.calendar, 'Friends');
  assert.ok(!all.find((b) => b.id === 'home')!.members.some((m) => m.label === 'Family'));

  // A chat hears Friends with its people by name and its calendar.
  const text = await promptFor('dinner with Sam on Friday');
  assert.match(
    text,
    /Friends \(community, they confirmed it\): The people I see outside work\. Holds: Sam Okoro, Lea Brandt, Ivo Marsh/
  );
  assert.match(text, /Friends \(community[^\n]*Uses calendar: Friends/);

  // Taken out by hand; then Home's own suggestion holds Family again once Friends lets it go.
  await editMember(friends.id, { kind: 'person', label: 'Ivo Marsh', weight: 0 }, 'remove');
  await editMember(friends.id, { kind: 'calendar', label: 'Family', weight: 0 }, 'remove');
  const after = await lifeBuckets();
  assert.ok(!after.find((b) => b.id === friends.id)!.members.some((m) => m.label === 'Ivo Marsh'));
  // Removed from Friends by hand: not put in by hand anywhere, so Home holds it again.
  assert.ok(after.find((b) => b.id === 'home')!.members.some((m) => m.label === 'Family'));

  // Kind and about as they put them, on a suggested bucket too.
  await choose('home', { kind: 'home', about: 'Mara, the kids and the lake.' });
  assert.equal(
    (await lifeBuckets()).find((b) => b.id === 'home')!.about,
    'Mara, the kids and the lake.'
  );

  // A source can move into their own bucket; deleting it lets everything go back.
  await place('own', { with: friends.id });
  assert.ok(
    (await lifeBuckets()).find((b) => b.id === friends.id)!.sources.some((x) => x.id === 'own')
  );
  assert.ok(await unmakeBucket(friends.id));
  assert.equal(
    (await lifeBuckets()).find((b) => b.id === friends.id),
    undefined
  );
});

test('what can be put in a bucket: names only, matching what was typed', async () => {
  await seed();
  const { bucketOptions } = await import('../src/lib/server/life/options.ts');
  const all = await bucketOptions();
  assert.ok(all.projects.some((m) => m.label === 'tidewatch'));
  assert.ok(all.topics.some((m) => m.label === 'Tidewatch sonar tuning' && m.id === 't:1'));
  assert.ok(all.calendars.some((m) => m.label === 'Family'));
  assert.ok(!all.calendars.some((m) => m.label === 'Birthdays'));
  const tide = await bucketOptions('tide');
  assert.deepEqual(tide.calendars, []);
  assert.ok(tide.projects.every((m) => m.label.toLowerCase().includes('tide')));
});

test('drag and drop: one thing moves from one bucket into another, and back', async () => {
  await seed();
  await suggestBuckets(null);
  const friends = await makeBucket('Friends', 'community');
  const family = { kind: 'calendar' as const, label: 'Family', weight: 0 };
  await moveMember('home', friends.id, family);
  let all = await lifeBuckets();
  assert.ok(all.find((b) => b.id === friends.id)!.members.some((m) => m.label === 'Family'));
  assert.ok(!all.find((b) => b.id === 'home')!.members.some((m) => m.label === 'Family'));
  await moveMember(friends.id, 'home', family);
  all = await lifeBuckets();
  assert.ok(all.find((b) => b.id === 'home')!.members.some((m) => m.label === 'Family'));
  assert.ok(!all.find((b) => b.id === friends.id)!.members.some((m) => m.label === 'Family'));
});
