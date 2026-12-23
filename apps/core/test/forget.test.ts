import '../../../packages/platform/test/mac-fixtures.ts';
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';
import type {
  AccessChoice,
  ClaimSource,
  RawItem,
  ReadContext,
  Source,
  SourceKind,
  UuliEvent
} from '@uuli/contract';
const { describeSources, itemId } = await import('@uuli/funnel');
import { useEmbedder } from '@uuli/models';
import type { ReadSource } from '../src/lib/api.ts';
import { emptyMemory, useThrowawayHome } from './home.ts';
import { execFileSync } from 'node:child_process';
import { forgetQuestion } from '../src/lib/settings/forget-label.ts';
import { forgetDone, forgetStarted } from '../src/lib/settings/forget-rows.ts';
import { sameVector } from './fake-embed.ts';
import { writeMailStore } from '../../../tools/persona-env/mail-store.ts';

// Forget works on real rows, read back as the app reads them; no AI is called.
const dir = useThrowawayHome('forget', { tmp: true });
const home = join(dir, 'home');
process.env.UULI_SCAN_HOME = home;
process.env.SHELL = '/usr/bin/true';

const { SOURCE_KINDS } = await import('@uuli/contract');
type Scanner = import('@uuli/funnel').Scanner;
const { memory } = await import('@uuli/memory');
const { scanAll } = await import('#lib/server/sources/scan.ts');
const { readSource } = await import('#lib/server/sources/read.ts');
const { visitsSource } = await import('#lib/server/sources/visits.ts');
const { filesSourceWith } = await import('#lib/server/sources/files.ts');
const { agentsSource } = await import('#lib/server/sources/agents.ts');
const { frontSource } = await import('#lib/server/sources/front.ts');
const { calendarSource } = await import('#lib/server/sources/calendar.ts');
const { mailSource } = await import('#lib/server/sources/mail.ts');
const { PROCESSORS } = await import('#lib/server/processors/index.ts');
const { runProcessors } = await import('#lib/server/processors/run.ts');
const { forget } = await import('#lib/server/forget.ts');
const { FORGOTTEN } = await import('#lib/settings/forget-label.ts');

const mem = async () => (await import('@uuli/memory')).memory();
const forgetModule = () => import('../src/lib/server/forget.ts');
const forgetRoute = () => import('../src/routes/api/forget/+server.ts');
const truthRoute = () => import('../src/routes/api/truth/+server.ts');
const revealRoute = () => import('../src/routes/api/reveal/+server.ts');

before(() => useEmbedder(sameVector));
after(() => useEmbedder(null));

const AT = '2026-11-20T09:00:00.000Z';

/** A POST as the page sends it. The routes read only the request; each call casts to its route. */
function posting(path: string, body: unknown): { request: Request } {
  return {
    request: new Request(`http://127.0.0.1${path}`, { method: 'POST', body: JSON.stringify(body) })
  };
}

/** One logged event, as a scan or a live reader writes it. */
function event(source: string, n: number, item?: RawItem): UuliEvent {
  return {
    id: `${source}:${n}@${AT}`,
    at: AT,
    seen: AT,
    source,
    kind: item ? 'item' : 'visit',
    handles: [],
    body: item ? { itemId: itemId(item), item: { ...item } } : { n }
  };
}

const ITEM: RawItem = {
  source: 'browser',
  kind: 'domain',
  key: 'pottery.example',
  label: 'Pottery forum',
  text: 'Pottery forum, visited weekly',
  weight: 3
};

/** One of the truth layer's claims read from these sources, under `handle`. */
function line(handle: string, sources: string[], source: ClaimSource = 'uuli.topics') {
  return {
    op: 'add' as const,
    claim: {
      subject: handle.startsWith('topic:') ? (handle as `topic:${string}`) : ('self' as const),
      text: `Line ${handle}`,
      source,
      force: 'states' as const,
      bound: 'sure' as const,
      saidAt: AT,
      receipts: sources.map((s) => ({ source: s, detail: 'pottery' })),
      handle
    }
  };
}

function topic(id: string, sources: string) {
  return {
    id,
    type: 'topic' as const,
    label: `Topic ${id}`,
    text: 'pottery, glaze, kiln',
    bucket: 'creative' as const,
    weight: 2,
    facts: { sources },
    tokens: ['pottery', 'glaze', 'kiln']
  };
}

/** Everything a scan, the watcher, a run and the user leave behind, from browser and others. */
async function seed(): Promise<void> {
  const m = await mem();
  await m.appendEvents([
    event('browser', 1, ITEM),
    event('browser.visits', 2),
    event('git', 3),
    event('git', 4)
  ]);
  const { projectItems } = await import('../src/lib/server/processors/items.ts');
  await projectItems({ now: new Date(AT) });
  await m.upsertNodes([topic('t:only-browser', 'browser'), topic('t:mixed', 'browser, git')]);
  const { apply } = await import('../src/lib/server/truth/apply.ts');
  const { notRight } = await import('../src/lib/server/truth/bind.ts');
  const formed = await apply('test', [
    line('topic:only-browser', ['browser']),
    line('topic:mixed', ['browser', 'git']),
    line('topic:corrected', ['browser']),
    line('you:own', ['browser'], 'you'),
    // Resting on events, not on named sources: no receipt ties it to the browser.
    line('finding:no-receipts', [], 'uuli.mirror')
  ]);
  await notRight(formed.added[2], { words: 'Not me' });
  const db = m.db;
  await db.query(
    `insert into moments (id, at, source, kind, title) values
       ('m-browser', $1, 'browser', 'visit', 'Pottery forum'),
       ('m-messages', $1, 'messages', 'message', 'A message from Sam')`,
    [AT]
  );
  await db.query(
    `insert into keepers (id, kind, title) values ('k1', 'ask', 'Send the glaze list')`
  );
  await db.query(`insert into chats (id, title) values ('c1', 'Pottery')`);
  await db.query(
    `insert into chat_messages (id, chat_id, role, text) values ('c1-q', 'c1', 'you', 'What do I make?')`
  );
  await db.query(
    `insert into writing (id, source, register, text) values
       ('w-commit', 'commits', 'team-chat', 'Fix the kiln timer'),
       ('w-message', 'messages', 'texting', 'See you at the studio')`
  );
  await m.setSetting('summary', 'A potter who fires on Sundays');
  // A reveal from before the Forget: its headline rests on what the browser read.
  await db.query(`insert into reveals (id, run_id, payload) values ('r1', 'run1', $1::jsonb)`, [
    JSON.stringify({
      headline: 'A potter',
      observations: [],
      createdAt: '2026-01-01T09:00:00.000Z'
    })
  ]);
  // Its headline as the reveal builds it: a claim per sentence (the truth layer).
  const { formHeadline } = await import('../src/lib/server/truth/formed.ts');
  await formHeadline({ headline: 'A potter' }, new Date('2026-01-01T09:00:00.000Z'));
}

/** A message someone sent the user, as the messages source logs it. */
function message(n: number, sender: string, handle: string): UuliEvent {
  return {
    id: `messages:imessage:${n}`,
    at: AT,
    seen: AT,
    source: 'messages',
    kind: 'message',
    handles: [handle],
    body: { sender, fromMe: false, conversation: handle, group: false, text: 'See you Sunday' }
  };
}

/** The people memory holds, as the people processor wrote them, by name. */
async function peopleNames(): Promise<string[]> {
  const things = await (await mem()).nodes({ type: 'entity', includeHidden: true });
  return things
    .filter((t) => t.facts.by === 'uuli.people')
    .map((t) => t.label)
    .sort();
}

beforeEach(async () => {
  const m = await mem();
  await m.resetGathered();
  await m.db.query(`delete from chats`);
});

test('forgetting a source removes what it read and what rests only on it', async () => {
  await seed();
  const m = await mem();
  const { forget } = await forgetModule();
  // The browser's item has a node before Forget, so its absence after is Forget's doing.
  assert.equal((await m.nodes({ type: 'item', includeHidden: true })).length, 1);

  const counts = await forget('browser');

  assert.deepEqual(counts, {
    events: 2,
    moments: 1,
    writing: 0,
    passages: 0,
    claims: 2,
    calendar: 0
  });
  const sources = (await m.events()).map((e) => e.source);
  assert.deepEqual(sources, ['git', 'git']);
  const moments = await m.db.query<{ id: string }>(`select id from moments`);
  assert.deepEqual(
    moments.rows.map((r) => r.id),
    ['m-messages']
  );
  assert.equal((await m.nodes({ type: 'item', includeHidden: true })).length, 0);
  const topics = (await m.nodes({ type: 'topic', includeHidden: true })).map((n) => n.id);
  assert.deepEqual(topics, ['t:mixed']);
  // Uuli's lines read from the browser alone go, the corrected one too; what the user said stays.
  const lines = (await m.claims())
    .filter((c) => c.handle)
    .map((c) => c.handle)
    .sort();
  assert.deepEqual(lines, ['finding:no-receipts', 'headline:0', 'topic:mixed', 'you:own']);
  assert.ok((await m.claims({ sources: ['you'] })).some((c) => c.words === 'Not me'));
  const kept = await m.db.query<{ n: number }>(
    `select (select count(*)::int from keepers) + (select count(*)::int from chat_messages) as n`
  );
  assert.equal(kept.rows[0].n, 2);
  assert.equal(await m.getSetting('summary'), null);
  const at = await m.getSetting<string>('forgotten-at');
  assert.ok(at && !Number.isNaN(Date.parse(at)));
});

test('after a Forget, recall no longer gives the reveal that rested on what was forgotten', async () => {
  await seed();
  const { recall } = await import('../src/lib/server/recall/index.ts');
  const { openGate } = await import('../src/lib/server/gate/index.ts');
  const { RECALL_BUDGET } = await import('../src/lib/server/recall/budget.ts');
  const cites = async () =>
    (
      await recall(
        { question: 'What do I make?', purpose: 'chat', budget: RECALL_BUDGET.chat },
        { gate: await openGate('chat') }
      )
    ).evidence.map((e) => e.cite);
  // Recall gives the reveal before Forget, so its absence after is Forget's doing.
  assert.ok((await cites()).includes('reveal'));

  await (await forgetModule()).forget('browser');

  assert.ok(!(await cites()).includes('reveal'));
});

test('while a Forget works, recall already leaves out the reveal it may rest on', async () => {
  await seed();
  const { Memory } = await import('@uuli/memory');
  const { holdMethod } = await import('./hold.ts');
  const { recall } = await import('../src/lib/server/recall/index.ts');
  const { openGate } = await import('../src/lib/server/gate/index.ts');
  const { RECALL_BUDGET } = await import('../src/lib/server/recall/budget.ts');
  const cites = async () =>
    (
      await recall(
        { question: 'What do I make?', purpose: 'chat', budget: RECALL_BUDGET.chat },
        { gate: await openGate('chat') }
      )
    ).evidence.map((e) => e.cite);
  assert.ok((await cites()).includes('reveal'));
  // Held at its first delete: the log's, once `forgotten-at` is set.
  const hold = holdMethod(Memory.prototype, 'forgetSource', () => true);
  try {
    const forgetting = (await forgetModule()).forget('browser');
    await hold.held;
    assert.ok(!(await cites()).includes('reveal'), 'a question asked during the Forget');
    hold.release();
    await forgetting;
  } finally {
    hold.release();
    hold.restore();
  }
});

test('forgetting a source rebuilds the people from the log, so only those it named go', async () => {
  const m = await mem();
  await m.appendEvents([
    message(1, 'Sam Rivera', 'sam@studio.example'),
    message(2, 'June Okafor', 'june@studio.example'),
    event('browser', 3)
  ]);
  const { PROCESSORS } = await import('../src/lib/server/processors/index.ts');
  const { runProcessors } = await import('../src/lib/server/processors/run.ts');
  await runProcessors(PROCESSORS, { now: new Date(AT) });
  assert.deepEqual(await peopleNames(), ['June Okafor', 'Sam Rivera']);
  const { forget } = await forgetModule();

  // The browser named nobody: the people are built again from the messages still logged.
  await forget('browser');
  assert.deepEqual(await peopleNames(), ['June Okafor', 'Sam Rivera']);

  // Every person was known only from messages, so forgetting them leaves nobody.
  await forget('messages');
  assert.deepEqual(await peopleNames(), []);
});

test('forgetting a source takes the writing it owns and leaves the rest', async () => {
  await seed();
  const m = await mem();
  const { forget } = await forgetModule();

  assert.equal((await forget('git')).writing, 1);
  const left = await m.db.query<{ id: string }>(`select id from writing`);
  assert.deepEqual(
    left.rows.map((r) => r.id),
    ['w-message']
  );
});

test('forgetting a source clears where the writing refresh got to for it, and only for it', async () => {
  await seed();
  const { saveState, writingState } = await import('../src/lib/server/writing/state.ts');
  const files = { '/home/notes.md': { fp: 'abc', kind: 'document' as const } };
  await saveState({ ...(await writingState()), commitsSince: AT, files });
  const { forget } = await forgetModule();

  await forget('git');
  const afterGit = await writingState();
  assert.equal(afterGit.commitsSince, undefined);
  assert.deepEqual(afterGit.files, files);

  await saveState({ ...afterGit, commitsSince: AT });
  await forget('files');
  const afterFiles = await writingState();
  assert.equal(afterFiles.commitsSince, AT);
  assert.deepEqual(afterFiles.files, {});
});

test('forgetting a source clears its first read and its read gaps, and keeps its cursor', async () => {
  const m = await mem();
  const { forget } = await forgetModule();
  const { firstReadAt, readSource } = await import('../src/lib/server/sources/read.ts');
  const { readGaps } = await import('../src/lib/server/sources/gaps.ts');
  // A read that finishes with a cursor and names a missed part: a first read, with a gap.
  const partRead = (id: string): Source => ({
    id,
    reads: 'Nothing real',
    runs: { everyMinutes: 2 },
    async *read(ctx) {
      // readSource hands every source a ReadContext; the contract's `read` names only its base.
      (ctx as ReadContext).missed('a made-up store', 'timeout');
      ctx.cursor('1');
    }
  });
  const read = new Date(AT);
  await readSource(partRead('messages'), { now: read, processors: [] });
  await readSource(partRead('browser'), { now: read, processors: [] });
  assert.deepEqual(await firstReadAt('messages'), read);
  assert.deepEqual((await readGaps()).map((g) => g.kind).sort(), ['browser', 'messages']);

  await forget('messages');

  assert.equal(await firstReadAt('messages'), null);
  assert.deepEqual(
    (await readGaps()).map((g) => g.kind),
    ['browser']
  );
  assert.deepEqual(await firstReadAt('browser'), read, 'another source keeps its first read');
  const entries = await m.getSetting<Record<string, { cursor?: string }>>('sources');
  assert.equal(entries?.messages?.cursor, '1', 'the cursor stays, so only what is new comes back');
});

test('a source that holds only writing is listed as read, so it can be forgotten', async () => {
  await seed();
  const m = await mem();
  await m.db.query(
    `insert into writing (id, source, register, text, added) values
       ('w-doc', 'documents', 'long-form', 'Glaze notes', $1)`,
    [AT]
  );
  const { GET } = await forgetRoute();
  const listed = (await (await GET()).json()) as { sources: ReadSource[] };
  const files = listed.sources.find((s) => s.id === 'files');
  // Counted, so it can be forgotten; when the writing was kept is not a read, so no time is shown.
  assert.deepEqual(
    { events: files?.events, moments: files?.moments, writing: files?.writing, last: files?.last },
    { events: 0, moments: 0, writing: 1, last: null }
  );
  assert.equal(listed.sources.find((s) => s.id === 'git')?.writing, 1);
});

test('the forget route lists every source and forgets the one it is given', async () => {
  await seed();
  const { GET, POST } = await forgetRoute();
  const { SOURCES } = await import('../src/lib/server/sources/index.ts');

  const listed = (await (await GET()).json()) as { sources: ReadSource[] };
  assert.deepEqual(
    listed.sources.map((s) => s.id),
    SOURCES.map((s) => s.id)
  );
  const browser = listed.sources.find((s) => s.id === 'browser');
  assert.equal(browser?.events, 2);
  assert.equal(browser?.moments, 1);

  const post = (body: unknown) => POST(posting('/api/forget', body) as Parameters<typeof POST>[0]);
  assert.equal((await post({ source: 'nowhere' })).status, 400);
  const done = await post({ source: 'browser' });
  assert.deepEqual(await done.json(), {
    ok: true,
    events: 2,
    moments: 1,
    writing: 0,
    passages: 0,
    claims: 2,
    calendar: 0
  });
});

test("That's wrong on an answer that cited one open item offers that item, whatever the words; only the press marks it done", async () => {
  await seed();
  const db = (await mem()).db;
  // The answer cited the item by id, as a chat keeps what an answer used.
  await db.query(
    `insert into chat_messages (id, chat_id, role, text, refs)
     values ('c1-a', 'c1', 'uuli', 'The glaze list is still to send.', '["item:k1"]'::jsonb)`
  );
  const { POST } = await truthRoute();
  const post = (body: unknown) => POST(posting('/api/truth', body) as Parameters<typeof POST>[0]);

  const done = await post({ message: 'c1-a', action: 'answer', words: 'That is wrong, I sent it' });
  // Their words are kept as what they told Uuli, one change with its own Undo.
  const { ok, offer, change } = (await done.json()) as Record<string, unknown>;
  assert.deepEqual({ ok, offer }, { ok: true, offer: { id: 'k1', title: 'Send the glaze list' } });
  assert.equal(typeof change, 'number');
  const status = await db.query<{ status: string }>(`select status from keepers where id = 'k1'`);
  assert.equal(status.rows[0]?.status, 'open', 'only the tap on the offer marks it done');

  // No words are read for a done: other words get the same offer, and the user's press decides.
  const notDone = await post({ message: 'c1-a', action: 'answer', words: 'It is due Friday' });
  const second = (await notDone.json()) as Record<string, unknown>;
  assert.deepEqual(
    { ok: second.ok, offer: second.offer },
    { ok: true, offer: { id: 'k1', title: 'Send the glaze list' } }
  );

  // An answer that does not exist, or no words, is refused.
  await assert.rejects(post({ message: 'none', action: 'answer', words: 'No' }), { status: 404 });
  await assert.rejects(post({ message: 'c1-a', action: 'answer' }), { status: 400 });
});

test('the reveal route says when the core swap cleared memory, only while no reveal exists', async () => {
  const m = await mem();
  const { GET } = await revealRoute();
  assert.deepEqual(await (await GET()).json(), { reveal: null, rebuilt: null });

  await m.setSetting('core-swap', { at: AT });
  assert.deepEqual(await (await GET()).json(), { reveal: null, rebuilt: AT });

  await m.db.query(
    `insert into reveals (id, run_id, payload) values ('r1', 'run1', '{"headline": "A potter"}')`
  );
  const withReveal = (await (await GET()).json()) as { reveal: unknown; rebuilt: unknown };
  assert.equal(withReveal.rebuilt, null);
  assert.deepEqual(withReveal.reveal, { headline: 'A potter' });
});

describe('what the next read brings back after Forget', () => {
  // What the next read brings back after Forget, for every source Settings lists, and that the
  // row's line says it. Each source is read once (its scan, and the watcher's reader where it has
  // one), forgotten, then read again. Every scanner is a test one except Messages', which works
  // from the log; the watcher's readers read a made-up home. Every name and address is made up.
  before(emptyMemory);

  const MINUTE = 60_000;
  const HOUR = 3_600_000;
  const NOW = new Date();
  const ago = (ms: number) => new Date(NOW.getTime() - ms);
  const ahead = (ms: number) => new Date(NOW.getTime() + ms);
  const FOLDER = join(home, 'Documents');

  const sqlite = (file: string, sql: string) => {
    mkdirSync(dirname(file), { recursive: true });
    execFileSync('/usr/bin/sqlite3', [file], { input: sql });
  };
  const appleSeconds = (d: Date) => Math.floor(d.getTime() / 1000) - 978_307_200;
  const chromiumTime = (d: Date) => (Math.floor(d.getTime() / 1000) + 11_644_473_600) * 1_000_000;

  beforeEach(async () => {
    rmSync(home, { recursive: true, force: true });
    mkdirSync(FOLDER, { recursive: true });
    const mem = await memory();
    await mem.resetGathered();
    const deep = { documents: false, searches: false, aiPrompts: false, fullDisk: false };
    const access: AccessChoice = {
      sources: Object.fromEntries(SOURCE_KINDS.map((k) => [k, true])),
      folders: [FOLDER],
      deep: { ...deep, messages: true, calendar: true, mail: true }
    };
    await mem.setSetting('access', access);
    await mem.setSetting('watch', { on: true, pausedUntil: null, aiSort: false });
  });

  /** The watcher's reader for a kind: what it is given before the first read, and one read. */
  type Live = { seed(): void; read(now: Date): Promise<void> };

  function messagesLive(): Live {
    return {
      seed: () =>
        sqlite(
          join(home, 'Library', 'Messages', 'chat.db'),
          `create table handle (ROWID integer primary key, id text);
  create table chat (ROWID integer primary key, chat_identifier text, display_name text, style integer);
  create table chat_message_join (chat_id integer, message_id integer);
  create table message (ROWID integer primary key, guid text, date integer, is_from_me integer, text text, attributedBody blob,
    handle_id integer, associated_message_type integer default 0, item_type integer default 0, thread_originator_guid text);
  insert into handle values (1, 'robin@example.com');
  insert into chat values (1, 'robin@example.com', null, 45);
  insert into message (ROWID, date, is_from_me, text, handle_id) values (1, ${BigInt(appleSeconds(ago(3 * HOUR))) * 1_000_000_000n}, 0, 'The harbor walk is on for Sunday', 1);
  insert into chat_message_join values (1, 1);`
        ),
      // The scan reads Messages itself, ninety days back, before its scanner runs.
      read: async () => {}
    };
  }

  const LIVE: Partial<Record<SourceKind, Live>> = {
    messages: messagesLive(),
    mail: {
      seed: () =>
        writeMailStore(home, [
          {
            from: { name: 'Robin Ash', address: 'robin@example.com' },
            to: [{ name: 'Sam', address: 'sam@example.com' }],
            subject: 'Harbor walk',
            at: ago(3 * HOUR),
            text: 'The harbor walk is on for Sunday.'
          }
        ]),
      read: async (now) => void (await readSource(mailSource, { now, processors: PROCESSORS }))
    },
    browser: {
      seed: () =>
        sqlite(
          join(home, 'Library', 'Application Support', 'Google', 'Chrome', 'Default', 'History'),
          `create table urls (id integer primary key, url text, title text, visit_count integer, last_visit_time integer);
  create table visits (id integer primary key, url integer, visit_time integer, visit_duration integer);
  insert into urls (id, url, title) values (1, 'https://tides.example/', 'Tides');
  insert into visits (url, visit_time) values (1, ${chromiumTime(ago(3 * HOUR))});`
        ),
      read: async (now) => void (await readSource(visitsSource, { now, processors: PROCESSORS }))
    },
    files: {
      seed: () => {},
      // Spotlight, faked: one file changed three minutes ago, listed for a read whose window holds
      // that time. A first read starts at its own moment, so a read five minutes ago comes first.
      read: async (now) => {
        const changed =
          ago(3 * MINUTE)
            .toISOString()
            .slice(0, 19) + 'Z';
        const files = filesSourceWith(async (_cmd, args) => {
          const [since, until] = [...(args.at(-1) ?? '').matchAll(/\$time\.iso\(([^)]+)\)/g)].map(
            (m) => m[1]
          );
          const listed = changed >= since && changed <= until;
          return {
            ok: true,
            stdout: listed ? `${FOLDER}/plan.md\n` : '',
            stderr: '',
            code: 0,
            timedOut: false
          };
        });
        if (now <= NOW) await readSource(files, { now: ago(5 * MINUTE), processors: PROCESSORS });
        await readSource(files, { now, processors: PROCESSORS });
      }
    },
    agents: {
      seed: () => {
        const log = join(home, '.claude', 'projects', '-Users-sam-Documents-harbor', 'a.jsonl');
        mkdirSync(dirname(log), { recursive: true });
        writeFileSync(log, '{}\n');
        utimesSync(log, ago(MINUTE), ago(MINUTE));
      },
      read: async (now) => void (await readSource(agentsSource, { now, processors: PROCESSORS }))
    },
    apps: {
      // A stretch in one app, logged as the sampler logs one when it ends.
      seed: () => {},
      read: async (now) => {
        if (now <= NOW) {
          await (
            await memory()
          ).appendEvents([
            {
              id: `apps.front:${ago(HOUR).getTime()}`,
              at: ago(HOUR).toISOString(),
              seen: ago(HOUR).toISOString(),
              source: 'apps.front',
              kind: 'focus',
              handles: [],
              body: { app: 'Notes', minutes: 12 }
            }
          ]);
          await runProcessors(PROCESSORS, { now });
        }
        await readSource(frontSource, { now, processors: PROCESSORS });
      }
    },
    calendar: {
      seed: () => {
        const s = appleSeconds(ahead(5 * HOUR));
        sqlite(
          join(home, 'Library/Group Containers/group.com.apple.calendar/Calendar.sqlitedb'),
          `create table Calendar (ROWID integer primary key, title text);
  create table Location (ROWID integer primary key, title text);
  create table Participant (ROWID integer primary key, owner_id integer, status integer, is_self integer);
  create table CalendarItem (ROWID integer primary key, summary text, start_date real, end_date real, all_day integer,
    calendar_id integer, location_id integer, has_recurrences integer, status integer, last_modified real,
    conference_url text, conference_url_detected text, self_attendee_id integer, organizer_id integer);
  create table OccurrenceCache (event_id integer, occurrence_date real, occurrence_start_date real);
  insert into Calendar values (1, 'Home');
  insert into CalendarItem (ROWID, summary, start_date, end_date, all_day, calendar_id, location_id, has_recurrences, status)
    values (1, 'Ferry to the island', ${s}, ${s + 3_600}, 0, 1, null, 0, 1);
  insert into OccurrenceCache (event_id, occurrence_date) values (1, ${s});`
        );
      },
      read: async (now) => void (await readSource(calendarSource, { now, processors: PROCESSORS }))
    }
  };

  /** A test scanner with one item; Messages keeps its own, which reads what the log holds. */
  function scan(kind: SourceKind, now: Date) {
    const item: RawItem = {
      source: kind,
      kind: 'test',
      key: `${kind}-thing`,
      label: `A ${kind} thing`,
      text: `A ${kind} thing, seen often`,
      weight: 1
    };
    const scanner: Scanner = { kind, label: kind, reads: 'test', run: async () => [item] };
    return scanAll(
      {
        sources: { [kind]: true },
        folders: [FOLDER],
        deep: {
          documents: false,
          searches: false,
          aiPrompts: false,
          fullDisk: false,
          messages: true,
          calendar: true
        }
      },
      {
        now,
        onProgress: () => {},
        scanners: kind === 'messages' ? {} : { [kind]: scanner }
      }
    );
  }

  /** What the log and the Day hold from a kind: scan items, and anything its live reader noted. */
  async function holds(kind: SourceKind) {
    const mem = await memory();
    const events = await mem.events({ sources: [kind] });
    const moments = await mem.db.query(`select 1 from moments where source = $1`, [kind]);
    return {
      scan: events.some((e) => e.source === kind && e.kind === 'item'),
      live: events.some((e) => e.kind !== 'item' && e.kind !== 'gone') || moments.rows.length > 0
    };
  }

  for (const kind of SOURCE_KINDS) {
    test(`after Forget, the next read of ${kind} brings back what its line says`, async () => {
      const live = LIVE[kind];
      live?.seed();
      await scan(kind, NOW);
      await live?.read(NOW);
      const first = await holds(kind);
      assert.ok(first.scan || kind === 'messages', 'the first scan logged an item');
      if (live) assert.ok(first.live, 'the first live read noted something');

      await forget(kind);
      await scan(kind, ahead(MINUTE));
      await live?.read(ahead(5 * MINUTE));
      const next = await holds(kind);

      // What the line promises: "only new" brings nothing past back; "stay(s) out of your Day"
      // brings the scan back and not what the watcher noted; otherwise everything comes back.
      const line = FORGOTTEN[kind];
      const onlyNew = line.includes('only new');
      const dayStaysOut = /stays? out of your Day/.test(line);
      assert.equal(next.scan, !onlyNew, `scan: ${line}`);
      if (live) assert.equal(next.live, !onlyNew && !dayStaysOut, `live: ${line}`);
    });
  }
});

describe("what each source's Forget asks", () => {
  // What each source's armed Forget asks. Settings' rows take their labels from `describeSources`.
  // A Record over every kind, so a new source fails the type check here until its question is
  // written down.
  const ASKS: Record<SourceKind, string> = {
    apps: 'Forget apps you use?',
    system: 'Forget this Mac?',
    tools: 'Forget tools and games?',
    git: 'Forget your code?',
    agents: 'Forget AI agents?',
    browser: 'Forget sites you visit?',
    files: 'Forget your files?',
    screenshots: 'Forget screenshots?',
    music: 'Forget music and podcasts?',
    messages: 'Forget messages?',
    calendar: 'Forget calendar?',
    mail: 'Forget mail?'
  };

  test('an armed Forget lowers only a lone first capital of every source label', () => {
    const sources = describeSources();
    assert.equal(sources.length, Object.keys(ASKS).length);
    for (const s of sources) assert.equal(forgetQuestion(s.label), ASKS[s.kind], s.kind);
  });
});

describe("each row's Forget kept apart", () => {
  // "What Uuli has read" keeps each row's Forget apart: a row waiting for a run says so until its
  // own Forget is done, whatever another row's Forget does.
  test('a Forget clicked during a run waits, and its row says so until it is done', () => {
    const rows = forgetStarted({}, 'files', { running: true });
    assert.deepEqual(rows, { files: 'waiting' });
    assert.deepEqual(forgetDone(rows, 'files'), {});
  });

  test('a Forget clicked with no run under way is only under way', () => {
    assert.deepEqual(forgetStarted({}, 'files', { running: false }), { files: 'forgetting' });
  });

  test('two Forgets waiting on two rows each keep their own line until their own is done', () => {
    const one = forgetStarted({}, 'files', { running: true });
    const two = forgetStarted(one, 'browser', { running: true });
    assert.deepEqual(two, { files: 'waiting', browser: 'waiting' });

    // The first to finish leaves the second waiting, and the other way round.
    assert.deepEqual(forgetDone(two, 'files'), { browser: 'waiting' });
    assert.deepEqual(forgetDone(two, 'browser'), { files: 'waiting' });
    assert.deepEqual(forgetDone(forgetDone(two, 'files'), 'browser'), {});
  });

  test('a second Forget after the run ended does not take the first row out of waiting', () => {
    const rows = forgetStarted(forgetStarted({}, 'files', { running: true }), 'browser', {
      running: false
    });
    assert.deepEqual(rows, { files: 'waiting', browser: 'forgetting' });
  });
});
