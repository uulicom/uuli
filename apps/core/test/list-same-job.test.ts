// One job, one item, when the lines about it come in one sort call
// (docs/decisions/2026-12-08_lines-about-one-job-make-one-item.md). The first list build reads
// many lines at once, so a later line can be about the job an earlier line in the same call
// brings: a maybe to an ask, a move, the same job chased in another chat, a yes with its own day.
// The sorter says so with `same_as`, and the later line joins the item the earlier one made. The
// user's own line is never an ask, and a one to one's line names who it is with. A fake AI app answers; every person, errand and date is made up.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, test } from 'node:test';
import { dayOf, type AccessChoice } from '@uuli/contract';
import { byPlace } from './fake-embed.ts';
import { namesOff, useThrowawayHome } from './home.ts';

const root = useThrowawayHome('list-same-job', { closeMemory: true });
process.env.UULI_SCAN_HOME = process.env.HOME;

const { memory } = await import('@uuli/memory');
const { useEmbedder } = await import('@uuli/models');
useEmbedder(byPlace);
const { useCliRunner } = await import('../src/lib/server/ai/run.ts');
const { fakeCli } = await import('./fake-cli.ts');
const { sortLines } = await import('../src/lib/server/processors/commitments.ts');
const { lineAs } = await import('../src/lib/server/watch/extract.ts');
const { kindOf } = await import('../src/lib/server/watch/keepers.ts');
const { answerOf } = await import('../src/lib/keepers/item-state.ts');
type Keeper = import('../src/lib/server/watch/keepers.ts').Keeper;
type Msg = import('@uuli/funnel').Msg;
type CliRun = import('../src/lib/server/ai/run.ts').CliRun;

const mem = await memory();
const agent = { cli: 'claude' as const, profileDir: join(root, 'profile') };
mkdirSync(agent.profileDir, { recursive: true });

/** Friday evening, 4 Dec 2026, on this Mac's clock. */
const NOW = new Date(2026, 11, 4, 21, 0);
/** A time in late November (the day) or early December (100 + the day). */
const at = (day: number, hour: number, minute = 0) =>
  new Date(2026, 10 + Math.floor(day / 100), day % 100, hour, minute).toISOString();

async function rows(): Promise<Keeper[]> {
  return (await mem.db.query<Keeper>(`select * from keepers order by found`)).rows;
}
const dayIn = (k: Keeper) =>
  k.due_day ? String(k.due_day).slice(0, 10) : k.due ? dayOf(new Date(k.due)) : null;

/** A line in a one to one with `who`; `mine` for the user's own. */
function line(id: string, who: string, when: string, text: string, mine = false): Msg {
  return {
    id,
    app: 'Messages',
    conversation: `chat-${who.split(' ')[0].toLowerCase()}`,
    conversationName: who,
    group: false,
    at: when,
    fromMe: mine,
    ...(mine ? {} : { sender: who }),
    text
  };
}

/** The day's moments of the lines, so a reply finds the line before it. */
async function heard(...msgs: Msg[]) {
  for (const m of msgs)
    await mem.db.query(
      `insert into moments (id, at, source, app, kind, title, detail, who, conversation, from_me)
       values ($1, $2, 'messages', $3, 'message', $4, $4, $5, $6, $7)`,
      [m.id, m.at, m.app, m.text, m.fromMe ? null : m.sender, m.conversation, m.fromMe]
    );
}

/** The numbers the sort call gave a line, found by the start of its words. */
function numbersOf(input: string, words: string): number[] {
  const heads = [...input.matchAll(/^\[(\d+)\] [^\n]*$/gm)];
  return heads.flatMap((h, i) => {
    const end = i + 1 < heads.length ? heads[i + 1].index : input.length;
    const own = input.slice(h.index + h[0].length, end).split('Before it, oldest first:')[0];
    return own.includes(words) ? [Number(h[1])] : [];
  });
}

interface Said {
  words: string;
  keep?: boolean;
  kind: string;
  title: string;
  due?: string | null;
  /** Where the user stands with whoever asked, as the sorter says it. */
  answer?: string;
  /** The words of the earlier line this one is about. */
  same?: string;
}

/** The AI app answers each line by its words. */
function sorter(said: Said[]) {
  const fake = fakeCli((run: CliRun) => {
    return {
      value: {
        items: said.flatMap((s) =>
          numbersOf(run.input, s.words).map((n) => ({
            n,
            keep: s.keep ?? true,
            kind: s.kind,
            title: s.title,
            due: s.due ?? null,
            ...(s.answer ? { answer: s.answer } : {}),
            item: null,
            same_as: s.same ? (numbersOf(run.input, s.same)[0] ?? null) : null
          }))
        )
      }
    };
  });
  useCliRunner(fake.runner);
  return fake;
}

/** The watcher's run over `msgs`: every line to the sorter, oldest first. */
async function read(...msgs: Msg[]) {
  await heard(...msgs);
  await sortLines(msgs, { agent, context: msgs, now: NOW });
}

beforeEach(async () => {
  for (const t of ['keepers', 'claims', 'moments'])
    await mem.db.query(`delete from ${t}`).catch(() => undefined);
  await mem.setSetting('access', {
    aiReadsText: true,
    sources: {},
    folders: [],
    agent
  } satisfies AccessChoice);
  await mem.setSetting('watch', { on: true, pausedUntil: null, aiSort: true });
  await mem.setSetting('person-labels', { 'dev rao': 4 });
});

const SHIFT = 'any chance you can cover Thursday 9 till 1? Ines is off sick';
const MAYBE = 'Aye probably, let me check';

test('a maybe the sorter says is about the earlier ask joins it', async () => {
  sorter([
    { words: SHIFT, kind: 'ask', title: "Cover Ines's shift", due: '2026-12-03T09:00' },
    { words: MAYBE, kind: 'promise', title: "Cover Ines's shift", same: SHIFT }
  ]);
  await read(
    line('n1', 'Nadia Brook', at(102, 11, 6), `Hey ${SHIFT}`),
    line('n2', 'Nadia Brook', at(102, 11, 9), MAYBE, true)
  );
  const all = await rows();
  assert.equal(all.length, 1);
  assert.deepEqual([all[0].kind, all[0].committed], ['ask', false]);
});

test('a later line that moves the job an earlier line asked for moves that item', async () => {
  const ASK = "Mum's flying in Sunday, lands at 2:10. Can you get her from the airport?";
  const MOVED = "Mum's flight got moved. Now Monday 9:50am, same airport. Sorry!";
  sorter([
    {
      words: ASK,
      kind: 'ask',
      title: 'Pick up Mum at the airport',
      due: '2026-12-06T14:10'
    },
    {
      words: MOVED,
      kind: 'plan',
      title: 'Pick up Mum at the airport',
      due: '2026-12-07T09:50',
      same: ASK
    }
  ]);
  await read(
    line('s1', 'Sol Rivera', at(30, 20), ASK),
    line('s2', 'Sol Rivera', at(104, 12), MOVED)
  );
  const all = await rows();
  assert.equal(all.length, 1, all.map((k) => `${k.kind}: ${k.title}`).join('; '));
  const [k] = all;
  assert.equal(k.kind, 'ask');
  assert.equal(k.title, 'Pick up Mum at the airport');
  assert.deepEqual([new Date(k.due!).getDate(), new Date(k.due!).getHours()], [7, 9]);
  assert.equal(new Date(k.due!).getMinutes(), 50);
  assert.ok(k.evidence.includes('s2'));
});

test('the same job chased in another chat joins the promise, never a second one', async () => {
  const CHASE = "Nope. I'll chase him";
  const PUSH = "Demo's Thursday now. Need your routes pushed tonight or I'll stub them";
  sorter([
    { words: CHASE, kind: 'promise', title: 'Chase Owen about the API routes' },
    {
      words: PUSH,
      kind: 'promise',
      title: 'Chase Owen to push the API routes',
      same: CHASE
    }
  ]);
  const before = line(
    'l0',
    'Leah Park',
    at(102, 13, 12),
    "Has Owen pushed anything? I can't see his branch"
  );
  await heard(before);
  await read(
    line('l1', 'Leah Park', at(102, 13, 15), CHASE, true),
    line('o1', 'Owen Hale', at(102, 14, 6), PUSH, true)
  );
  const all = await rows();
  assert.equal(all.length, 1, all.map((k) => `${k.kind}: ${k.title}`).join('; '));
  assert.equal(all[0].title, 'Chase Owen to push the API routes');
  assert.deepEqual([...all[0].evidence].sort(), ['l1', 'o1']);
});

test("a yes naming its own day keeps that day, not the asker's", async () => {
  const ASK = 'Also can you bring back my stethoscope? You grabbed it Thursday by mistake';
  const YES = "Ha, it's in my bag. Saturday night";
  sorter([
    { words: ASK, kind: 'ask', title: "Return Piet's stethoscope" },
    {
      words: YES,
      kind: 'promise',
      title: "Return Piet's stethoscope",
      due: '2026-12-05',
      answer: 'yes',
      same: ASK
    }
  ]);
  await read(
    line('p1', 'Piet Mol', at(104, 19, 9), ASK),
    line('p2', 'Piet Mol', at(104, 19, 12), YES, true)
  );
  const all = await rows();
  assert.equal(all.length, 1, all.map((k) => `${k.kind}: ${k.title}`).join('; '));
  assert.deepEqual([all[0].kind, all[0].committed, dayIn(all[0])], ['ask', true, '2026-12-05']);
});

test("a yes reads the job's title again", async () => {
  const ASK = "Wine Friday? The kids are at their dad's";
  sorter([
    {
      words: ASK,
      kind: 'ask',
      title: 'Reply to Bea about wine',
      due: '2026-12-04'
    },
    {
      words: 'Yes!! 8pm at mine',
      kind: 'promise',
      title: 'Have Bea over for wine',
      due: '2026-12-04T20:00',
      answer: 'yes',
      same: ASK
    }
  ]);
  await read(
    line('b1', 'Bea Moss', at(102, 19), ASK),
    line('b2', 'Bea Moss', at(102, 19, 21), 'Yes!! 8pm at mine', true)
  );
  const all = await rows();
  assert.equal(all.length, 1);
  assert.deepEqual([all[0].title, all[0].committed], ['Have Bea over for wine', true]);
  assert.equal(new Date(all[0].due!).getHours(), 20);
});

test('a one to one line names who it is with, as the call names them', async (t) => {
  await namesOff(t);
  const CALL = "Uncle, can we discuss? I'll call you this week";
  const fake = sorter([{ words: CALL, kind: 'promise', title: 'Call contact 4 about the rent' }]);
  await read(line('d1', 'Dev Rao', at(25, 10), CALL, true));
  assert.match(fake.runs[0].input, /one to one with contact 4/);
  assert.doesNotMatch(fake.runs[0].input, /Dev Rao/);
  assert.deepEqual(
    (await rows()).map((k) => k.title),
    ['Call Dev Rao about the rent']
  );
});

test("the user's own line is never kept as an ask", () => {
  const mine = lineAs(line('x1', 'Nadia Brook', NOW.toISOString(), MAYBE, true), 'promise', 'test');
  assert.equal(kindOf(mine, { keep: true, kind: 'ask' }), 'promise');
  assert.equal(kindOf(mine, { keep: true, kind: 'support' }), 'promise');
  assert.equal(kindOf(mine, { keep: true, kind: 'plan' }), 'plan');
  const theirs = lineAs(
    line('x2', 'Nadia Brook', NOW.toISOString(), `Hey ${SHIFT}`),
    'ask',
    'test'
  );
  assert.equal(kindOf(theirs, { keep: true, kind: 'ask' }), 'ask');
});
