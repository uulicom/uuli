// The sorter's fields stand, and the Mac only checks them (round 2, Shapes J and K). By property
// over any wording of the line, with the sorter stubbed:
// - a `due` in ISO form is kept as given; any other `due` is refused and nothing is written;
// - a `due_from` the call was not shown is refused; one it was shown gives its day, or a question
//   on the card when the day differs, never a correction;
// - a time on the sender's own clock is put on the user's clock with the zone the user set for
//   that person, and asked about ("Where are they?") when none is set;
// - a new item and a reply keep the sorter's holder and answer, through the one writer; with no
//   sorter a reply is never a yes.
// Every person, line and date here is invented.
// docs/decisions/2026-12-09_the-sorter-gives-the-day-and-the-mac-checks-it.md
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, test } from 'node:test';
import { dayOf, type AccessChoice, type ItemAnswer } from '@uuli/contract';
import { useThrowawayHome } from './home.ts';
import { byPlace } from './fake-embed.ts';
import { anyWording, forAll, noiseText, seedOf, type Rng } from './property/gen.ts';

const root = useThrowawayHome('sorter-fields', { closeMemory: true });

const { memory } = await import('@uuli/memory');
const { useEmbedder } = await import('@uuli/models');
useEmbedder(byPlace);
const { useCliRunner } = await import('../src/lib/server/ai/run.ts');
const { fakeCli } = await import('./fake-cli.ts');
const { sortLines } = await import('../src/lib/server/processors/commitments.ts');
const { lineAs } = await import('../src/lib/server/watch/extract.ts');
const { messageEvent } = await import('../src/lib/server/sources/messages.ts');
const { saveState } = await import('../src/lib/server/watch/state.ts');
const { answerZone, keep } = await import('../src/lib/server/watch/keepers.ts');
const { personZone, setPersonZone, wallTimeIn } = await import('../src/lib/server/life/place.ts');
const { personOfMessage } = await import('../src/lib/server/truth/formed.ts');
const { answerOf, holderOf } = await import('../src/lib/keepers/item-state.ts');
type Keeper = import('../src/lib/server/watch/keepers.ts').Keeper;
type Msg = import('@uuli/funnel').Msg;

const mem = await memory();
const db = mem.db;
const agent = { cli: 'claude' as const, profileDir: join(root, 'profile') };
mkdirSync(agent.profileDir, { recursive: true });

/** A Monday morning, 7 Dec 2026, on this Mac's clock. */
const MON = new Date(2026, 11, 7, 9, 0);
const PEOPLE = ['Hal Brennan', 'June Ebbs', 'Rafi Sato', 'Dina Arden'] as const;

/** The sorter answers `entries` to every call. */
function sorter(entries: Record<string, unknown>[]) {
  const fake = fakeCli(() => ({ value: { items: entries } }));
  useCliRunner(fake.runner);
  return fake;
}

/** One sorter entry about line [0], a new thing unless it names an item. */
const entry = (e: Record<string, unknown>) => ({
  n: 0,
  keep: true,
  kind: 'ask',
  title: 'Sand the oak sideboard',
  due: null,
  item: null,
  ...e
});

let seq = 0;
/** A one to one line `minutes` before `MON`, logged as the watcher logs it. */
async function line(text: string, o: Partial<Msg> = {}): Promise<Msg> {
  const who = o.sender ?? PEOPLE[0];
  const m: Msg = {
    id: `m-${++seq}`,
    app: 'Messages',
    conversation: `chat-${who.split(' ')[0].toLowerCase()}`,
    conversationName: who,
    group: false,
    at: new Date(MON.getTime() - 20 * 60_000 + seq * 1000).toISOString(),
    fromMe: false,
    sender: who,
    text,
    ...o
  };
  if (m.fromMe) m.sender = undefined;
  await mem.appendEvents([messageEvent(m, m.at)]);
  await db.query(
    `insert into moments (id, at, source, app, kind, title, detail, who, conversation, from_me)
     values ($1, $2, 'messages', $3, 'message', $4, $5, $6, $7, $8) on conflict (id) do nothing`,
    [m.id, m.at, m.app, m.sender ?? 'You', m.text, m.sender ?? null, m.conversation, m.fromMe]
  );
  return m;
}

/** The watcher reads `m` with sorting on: the line goes to the sorter. */
async function read(m: Msg): Promise<void> {
  await sortLines([m], { agent, context: [m], now: MON });
}

async function rows(): Promise<Keeper[]> {
  return (await db.query<Keeper>(`select * from keepers order by found`)).rows;
}

/** A row's due as the sorter would have said it: `YYYY-MM-DD`, or the instant. */
const dueOf = (k: Keeper) =>
  k.due_day ? String(k.due_day).slice(0, 10) : k.due ? new Date(k.due).toISOString() : null;

/** An ISO due near `MON`: a day, or a local time with minutes. */
function isoDue(r: Rng): string {
  const day = `2026-12-${String(r.int(7, 30)).padStart(2, '0')}`;
  return r.chance(0.5)
    ? day
    : `${day}T${String(r.int(7, 21)).padStart(2, '0')}:${String(r.int(0, 59)).padStart(2, '0')}`;
}

beforeEach(async () => {
  await db.query(`delete from keepers`);
  await db.query(`delete from claims`).catch(() => undefined);
  await mem.setSetting('access', {
    aiReadsText: true,
    sources: {},
    folders: [],
    agent
  } satisfies AccessChoice);
  await saveState({ on: true, pausedUntil: null, aiSort: true });
});

test('for any wording, an ISO due is kept as given and any other due is refused', async () => {
  await forAll(
    seedOf('sorter-iso-due'),
    24,
    (r) => ({
      text: anyWording(r),
      iso: r.chance(0.6),
      due: '',
      r
    }),
    async (c) => {
      await db.query(`delete from keepers`);
      const due = c.iso
        ? isoDue(c.r)
        : c.r.pick([noiseText(c.r), 'Friday', 'next week', 'none', '7/12']);
      sorter([entry({ due })]);
      await read(await line(c.text));
      const all = await rows();
      if (!c.iso) return all.length === 0 || `a refused due wrote ${all.length} rows`;
      if (all.length !== 1) return `wrote ${all.length} rows`;
      const want = due.length === 10 ? due : new Date(due).toISOString();
      return dueOf(all[0]) === want || `kept ${dueOf(all[0])} for ${due}`;
    }
  );
});

test('a due_from the call was not shown is refused; one it was shown gives its day or asks', async () => {
  await db.query(
    `insert into keepers (id, kind, title, who, conversation, app, due_day, evidence, subject, found)
     values ('k:party', 'plan', 'Lena''s birthday party', 'June Ebbs', 'chat-june', 'Messages',
       '2026-12-13', '["first"]'::jsonb, 'lena birthday party', $1)`,
    [new Date(MON.getTime() - 86_400_000).toISOString()]
  );
  await forAll(
    seedOf('sorter-due-from'),
    12,
    (r) => ({ text: anyWording(r), pick: r.int(0, 2) }),
    async (c) => {
      await db.query(`delete from keepers where id <> 'k:party'`);
      await db.query(`update keepers set ask_again = false, history = '[]'::jsonb`);
      // Not shown: a number past the items the call was given.
      if (c.pick === 0) {
        sorter([entry({ kind: 'promise', due: null, due_from: 9 })]);
        await read(await line(c.text, { sender: 'June Ebbs' }));
        return (await rows()).length === 1 || 'a due_from never shown wrote an item';
      }
      // Shown, no day of its own: the party's day, resting on it.
      if (c.pick === 1) {
        sorter([entry({ kind: 'ask', due: null, due_from: 1 })]);
        await read(await line(c.text, { sender: 'June Ebbs' }));
        const k = (await rows()).find((x) => x.id !== 'k:party');
        if (!k) return 'nothing kept';
        return (
          (String(k.due_day).slice(0, 10) === '2026-12-13' && k.rests_on === 'k:party') ||
          `kept ${k.due_day} resting on ${k.rests_on}`
        );
      }
      // Shown, with a day that differs: kept as given, and asked about on the card.
      sorter([entry({ kind: 'ask', due: '2026-12-12', due_from: 1 })]);
      await read(await line(c.text, { sender: 'June Ebbs' }));
      const k = (await rows()).find((x) => x.id !== 'k:party');
      if (!k) return 'nothing kept';
      const last = k.history.at(-1);
      return (
        (String(k.due_day).slice(0, 10) === '2026-12-12' && k.ask_again && last?.doubt === 'day') ||
        `due ${k.due_day}, ask_again ${k.ask_again}, doubt ${last?.doubt}`
      );
    }
  );
});

test("a time on the sender's own clock uses the zone set for them, or asks where they are", async () => {
  const zone = 'Asia/Kolkata';
  const wall = '2026-12-09T12:00';
  // None set: the time stays as given, and the card asks.
  sorter([entry({ due: wall, their_clock: true })]);
  const first = await line('noon my time works, can you send the drawings before then?', {
    sender: 'Rafi Sato'
  });
  await read(first);
  const [asked] = await rows();
  const person = await personOfMessage(db, first.id);
  assert.ok(person);
  assert.equal(asked.ask_again, true);
  assert.equal(asked.history.at(-1)?.doubt, 'day');
  assert.deepEqual(asked.history.at(-1)?.zone, { person });
  // The answer on the card keeps the zone for that person and moves the time to the user's clock.
  const undo = await answerZone(db, asked.id, zone);
  assert.ok(undo);
  assert.equal(await personZone(person), zone);
  const [moved] = await rows();
  assert.equal(new Date(moved.due!).toISOString(), wallTimeIn(wall, zone)!.toISOString());
  assert.equal(moved.ask_again, false);

  // Set: the next time they give on their own clock is put on the user's at once.
  await db.query(`delete from keepers`);
  assert.equal(await setPersonZone(person, zone), true);
  sorter([entry({ due: '2026-12-10T09:30', their_clock: true, title: 'Ring Rafi' })]);
  await read(await line('ring me 9.30 my time tomorrow', { sender: 'Rafi Sato' }));
  const [k] = await rows();
  assert.equal(new Date(k.due!).toISOString(), wallTimeIn('2026-12-10T09:30', zone)!.toISOString());
  assert.equal(k.ask_again, false);
  // An unknown zone is refused.
  assert.equal(await setPersonZone(person, 'Atlantis/Lost_City'), false);
});

test("a new item keeps the sorter's holder; a reply keeps its answer; with no sorter a reply is no yes", async () => {
  const ANSWERS: ItemAnswer[] = ['yes', 'no', 'maybe'];
  await forAll(
    seedOf('sorter-holder-answer'),
    12,
    (r) => ({
      ask: anyWording(r),
      reply: anyWording(r),
      who: r.pick(PEOPLE),
      answer: r.pick([...ANSWERS, null] as (ItemAnswer | null)[]),
      sorting: r.chance(0.7)
    }),
    async (c) => {
      await db.query(`delete from keepers`);
      // Their line, which the sorter says they will do themselves: it waits on them.
      sorter([entry({ kind: 'ask', title: 'Chase the accounts', holder: c.who })]);
      const theirs = await line(c.ask, { sender: c.who });
      await read(theirs);
      const [k] = await rows();
      if (!k) return 'their line kept nothing';
      if (holderOf(k) !== c.who) return `holder ${holderOf(k)}, not ${c.who}`;
      // The user's reply to it: the sorter's answer, or none; with no sorter, an inline reply that
      // joins the ask and is never a yes.
      const reply = await line(c.reply, {
        sender: c.who,
        fromMe: true,
        conversation: theirs.conversation,
        replyTo: theirs.id
      });
      if (c.sorting) {
        sorter([entry({ kind: 'promise', ...(c.answer ? { answer: c.answer } : {}) })]);
        await read(reply);
      } else await keep(db, lineAs(reply, 'promise', 'the reader'), undefined, MON);
      const after = (await rows()).find((x) => x.id === k.id)!;
      const want = c.sorting && c.answer ? c.answer : 'asked';
      return answerOf(after) === want || `answer ${answerOf(after)}, want ${want}`;
    }
  );
});

test('the day a reply was sent is said, never the days its words name', async () => {
  const { repliedOn } = await import('../src/lib/server/watch/context.ts');
  await forAll(
    seedOf('replied-on'),
    20,
    (r) => anyWording(r),
    (text) => {
      const said = repliedOn({ reply: text, reply_at: MON.toISOString() }, MON);
      return said === ` on Mon ${dayOf(MON).slice(8).replace(/^0/, '')} Dec` || said;
    }
  );
});
