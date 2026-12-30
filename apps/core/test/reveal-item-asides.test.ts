// A message the reveal reads that is a list item's evidence says where the item stands, in its
// head, from the one state (docs/decisions/2026-12-09_a-line-on-your-list-says-where-it-stands.md).
// Properties, over generated items in every state:
// - each evidence line carries exactly one aside, and it says the section `sectionOf` gives;
// - the words that leave are the same with and without it: only the head differs.
// Then the examples, the read from memory, the check after writing, and Memory's "Still open".
// Every name, message and item here is invented.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { useThrowawayHome } from './home.ts';
import { forAll, rng, seedOf, type Rng } from './property/gen.ts';

useThrowawayHome('reveal-item-asides', { closeMemory: true, scan: true });
const { memory } = await import('@uuli/memory');
const { asidesOf, daysFrom, evidenceItems, itemAside, listedItems } =
  await import('#lib/server/passages/item-aside.ts');
type EvidenceItem = import('#lib/server/passages/item-aside.ts').EvidenceItem;
const { passageLine } = await import('#lib/server/recall/passages.ts');
const { sectionLead } = await import('#lib/server/recall/truth-lines.ts');
const { sectionOf, stateOf } = await import('#lib/keepers/item-state.ts');
const { assemble, checkClaims, PORTRAIT_SYSTEM } = await import('#lib/server/reveal/write.ts');
const { stillOpen, STILL_OPEN } = await import('#lib/memory/still-open.ts');
const { buildPacks } = await import('#lib/server/reveal/packs.ts');

/** Wednesday 9 December 2026, mid-morning, on this Mac's clock. */
const NOW = new Date(2026, 11, 9, 10, 0);
const KINDS = ['ask', 'support', 'promise', 'remember', 'plan'] as const;
const STATUSES = ['open', 'open', 'open', 'done', 'dismissed', 'past'] as const;
const ANSWERS = [undefined, 'yes', 'offered', 'asked', 'maybe', 'no'] as const;
const TITLES = ['Send the timber quote', 'Draft the stall rota', 'Ring about the van'] as const;

/** An item in a state drawn at random, with `n` messages of evidence of its own. */
function genItem(r: Rng, id: string, n: number): EvidenceItem {
  const answer = r.pick(ANSWERS);
  const due = r.int(0, 2);
  const shift = r.int(-9, 9);
  const day = new Date(2026, 11, 9 + shift);
  const iso = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;
  return {
    id,
    kind: r.pick(KINDS),
    title: r.pick(TITLES),
    status: r.pick(STATUSES),
    committed: r.chance(0.5),
    due: due === 1 ? new Date(2026, 11, 9 + shift, r.int(8, 18)).toISOString() : null,
    due_day: due === 2 ? iso : null,
    waiting_on: r.pick([null, null, '', 'Hal Brennan']),
    reply: r.chance(0.3) ? 'I can do Friday' : null,
    history: [
      { change: 'Found in a message', at: new Date(2026, 11, 1).toISOString() },
      ...(answer
        ? [{ change: 'You answered', at: new Date(2026, 11, 3).toISOString(), answer }]
        : [])
    ],
    evidence: Array.from({ length: n }, (_, i) => `whatsapp:${id}:${i}`),
    found: new Date(2026, 11, 1).toISOString()
  };
}

/** A message passage for one evidence id, from the user or from someone else. */
const passageFor = (r: Rng, evidence: string) => ({
  id: `msg:${evidence}`,
  kind: 'message',
  title: 'WhatsApp, with Hal Brennan',
  text: r.pick([
    "Yes, I'll draft it tonight",
    'Can you send the quote by Thursday?',
    'Sorted, thanks'
  ]),
  at: new Date(2026, 11, 2, 18, 5),
  from_me: r.chance(0.5),
  who: 'Hal Brennan'
});

/** What the aside must say for an item, from the one reader. */
function expected(k: EvidenceItem): string {
  const s = stateOf(k);
  if (s.status !== 'open') return `: ${s.status} `;
  const lead = sectionLead(
    {
      section: sectionOf({ ...s, kind: k.kind }),
      kind: k.kind,
      answer: s.answer,
      holder: s.holder,
      who: null
    },
    () => 'them'
  );
  return `: open, ${lead.charAt(0).toLowerCase()}${lead.slice(1)}`;
}

const count = (text: string, part: string) => text.split(part).length - 1;

test('every evidence line carries exactly one aside, and it says the section sectionOf gives', async () => {
  await forAll(
    seedOf('reveal-item-asides'),
    300,
    (r) =>
      Array.from({ length: r.int(1, 5) }, (_, i) =>
        genItem(r.fork(`item${i}`), `k:${i}`, r.int(1, 3))
      ),
    (items) => {
      const r = rng(items.length);
      const tags = new Map(items.map((k, i) => [k.id, `[L${i + 1}]`]));
      const asides = asidesOf(items, NOW, (id) => tags.get(id)!);
      for (const k of items)
        for (const e of k.evidence) {
          const a = asides.get(`msg:${e}`);
          if (!a) return `no aside for ${e}`;
          if (a.item !== k.id) return `${e} says another item`;
          const line = passageLine({ ...passageFor(r, e), aside: a.aside });
          const head = line.passage.head ?? '';
          if (count(head, 'their list') !== 1) return `not one aside: ${head}`;
          if (!head.includes(`their list ${tags.get(k.id)}${expected(k)}`))
            return `aside does not say its section: ${a.aside}, wanted ${expected(k)}`;
          if (a.open !== (stateOf(k).status === 'open')) return 'open flag disagrees with status';
          if (/Hal|Brennan/.test(a.aside)) return `a name in the aside: ${a.aside}`;
        }
      return true;
    }
  );
});

test('the words that leave are the same with the aside: only the head differs', async () => {
  await forAll(
    seedOf('reveal-item-asides-words'),
    200,
    (r) => ({ k: genItem(r, 'k:1', 1), r }),
    ({ k, r }) => {
      const p = passageFor(r, k.evidence[0]);
      const plain = passageLine(p);
      const aside = itemAside(k, NOW, '[L1]');
      const marked = passageLine({ ...p, aside });
      if (plain.passage.passage !== marked.passage.passage) return 'the words changed';
      if (plain.passage.mine !== marked.passage.mine) return 'whose words changed';
      if (marked.passage.head !== `${plain.passage.head} · ${aside}`)
        return `head is not the old head with the aside: ${marked.passage.head}`;
      return true;
    }
  );
});

const item = (over: Partial<EvidenceItem>): EvidenceItem => ({
  id: 'k:1',
  kind: 'ask',
  title: 'Send the timber quote',
  status: 'open',
  committed: false,
  due: null,
  due_day: null,
  waiting_on: null,
  reply: null,
  history: [],
  evidence: ['whatsapp:1'],
  found: new Date(2026, 11, 1).toISOString(),
  ...over
});

test('a promise with a day, an ask not answered, one handed on and one done, in words', () => {
  assert.equal(
    itemAside(item({ kind: 'promise', committed: true, due_day: '2026-12-11' }), NOW, '[L1]'),
    'their list [L1]: open, they said they would, due Fri 11 Dec, 2 days ahead'
  );
  assert.equal(itemAside(item({}), NOW), 'their list: open, asked of them');
  assert.equal(
    itemAside(item({ committed: true, waiting_on: 'Hal Brennan', due_day: '2026-12-07' }), NOW),
    'their list: open, waiting on them, due Mon 7 Dec, 2 days past'
  );
  assert.equal(
    itemAside(
      item({
        status: 'done',
        history: [{ change: 'You marked it done', at: new Date(2026, 11, 3, 9).toISOString() }]
      }),
      NOW
    ),
    'their list: done 3 Dec'
  );
  assert.equal(daysFrom('2026-12-09', NOW), 'today');
  assert.equal(daysFrom('2026-12-10', NOW), '1 day ahead');
});

test('a message that is evidence for two items says the open one', () => {
  const done = item({ id: 'k:done', status: 'done', evidence: ['m:1'] });
  const open = item({ id: 'k:open', evidence: ['m:1'] });
  const asides = asidesOf([done, open], NOW);
  assert.equal(asides.get('msg:m:1')?.item, 'k:open');
  assert.equal(asidesOf([open, done], NOW).get('msg:m:1')?.item, 'k:open');
});

test('only items with a line among the passages are tagged', () => {
  const tagged: string[] = [];
  const a = item({ id: 'k:a', evidence: ['m:1'] });
  const b = item({ id: 'k:b', evidence: ['m:2'] });
  asidesOf([a, b], NOW, (id) => (tagged.push(id), `[${id}]`), new Set(['msg:m:1']));
  assert.deepEqual(tagged, ['k:a']);
});

test('the items a passage is evidence for are read from the list as it stands', async () => {
  const db = (await memory()).db;
  await db.query('delete from keepers');
  await db.query(
    `insert into keepers (id, kind, title, confidence, title_by, evidence, committed, due_day, status)
     values ('k:quote', 'promise', 'Send the timber quote', 'heard', 'them', '["imessage:41"]'::jsonb, true, '2026-12-11', 'open'),
            ('k:rota', 'ask', 'Draft the stall rota', 'heard', 'them', '["imessage:42", "imessage:43"]'::jsonb, false, null, 'done'),
            ('k:van', 'ask', 'Ring about the van', 'heard', 'them', '["imessage:99"]'::jsonb, false, null, 'open')`
  );
  const listed = await listedItems(NOW);
  const rows = evidenceItems(listed, ['msg:imessage:41', 'msg:imessage:43', 'doc:x:0']);
  assert.deepEqual(rows.map((r) => r.id).sort(), ['k:quote', 'k:rota']);
  const asides = asidesOf(rows, NOW, (id) => `[${id === 'k:quote' ? 'L1' : 'L2'}]`);
  assert.equal(
    asides.get('msg:imessage:41')?.aside,
    'their list [L1]: open, they said they would, due Fri 11 Dec, 2 days ahead'
  );
  assert.match(asides.get('msg:imessage:43')?.aside ?? '', /^their list \[L2\]: done /);
  assert.deepEqual(evidenceItems(listed, ['doc:x:0']), []);
});

test("the reveal's packs: the person's evidence lines carry their item's aside, the rest none", async () => {
  const mem = await memory();
  const db = mem.db;
  await db.query('delete from keepers');
  await db.query('delete from passages');
  // Real time: the people the reveal reads are those of the last 90 days.
  const now = new Date();
  const ago = (h: number) => new Date(now.getTime() - h * 3_600_000).toISOString();
  const line = (n: number, text: string, mine: boolean, h: number) => ({
    id: `msg:imessage:${n}`,
    source: 'messages',
    kind: 'message',
    item: `messages:imessage:${n}`,
    title: 'Messages, with Hal Brennan',
    text,
    at: ago(h),
    from_me: mine,
    who: mine ? null : 'Hal Brennan',
    conversation: '+447700900123',
    app: 'Messages'
  });
  await mem.upsertPassages([
    line(1, 'Could you write up the bad news for the team?', false, 16 * 24 + 1),
    line(2, "Yes, I'll draft it tonight", true, 16 * 24),
    line(3, 'Lovely weather at the yard today', false, 8 * 24),
    line(4, 'Did the rota go out?', false, 20),
    line(5, 'Sent it this morning', true, 19),
    ...Array.from({ length: 8 }, (_, i) => ({
      ...line(6 + i, `The mural opening, note ${i}.`, false, 1),
      title: 'Messages, with Kit',
      who: 'Kit',
      conversation: 'mural-club'
    }))
  ]);
  const due = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 2);
  const year = due.getFullYear() === now.getFullYear() ? '' : ` ${due.getFullYear()}`;
  const dueDay = `${due.getFullYear()}-${String(due.getMonth() + 1).padStart(2, '0')}-${String(due.getDate()).padStart(2, '0')}`;
  await db.query(
    `insert into keepers (id, kind, title, confidence, title_by, evidence, committed, due_day, status)
     values ('k:news', 'ask', 'Write up the bad news', 'heard', 'them', '["imessage:1", "imessage:2"]'::jsonb, true, $1, 'open'),
            ('k:rota', 'ask', 'Send the rota', 'heard', 'them', '["imessage:4", "imessage:5"]'::jsonb, true, null, 'done')`,
    [dueDay]
  );
  await (await memory()).setSetting('access', { aiReadsText: true, sources: {}, folders: [] });
  const packs = await buildPacks({ now });
  const people = packs.packs.find((p) => p.id === 'people');
  assert.ok(people, 'a people pack');
  assert.ok(!people.lines.some((l) => l.text.includes('The mural opening')));
  const moments = packs.packs.find((p) => p.id === 'moments');
  assert.equal(
    moments?.lines.filter((l) => l.passage?.passage.includes('The mural opening')).length,
    1
  );
  const heads = new Map(
    people.lines.flatMap((l) => (l.passage ? [[l.passage.passage, l.passage.head ?? '']] : []))
  );
  const headOf = (words: string) =>
    [...heads].find(([w]) => w.includes(words))?.[1] ?? `(no line: ${words})`;
  assert.match(
    headOf("I'll draft it tonight"),
    new RegExp(
      String.raw`their list \[L\d\]: open, they said they would, due \w{3} \d+ \w{3}${year}, 2 days ahead$`
    )
  );
  assert.match(headOf('Sent it this morning'), /their list \[L\d\]: done /);
  assert.ok(heads.has('Lovely weather at the yard today'));
  assert.doesNotMatch(headOf('Lovely weather'), /their list/);
  const open = packs.cites[packs.openTags?.[0] ?? ''];
  assert.deepEqual(open, ['item:k:news']);
  assert.equal(packs.openTags?.length, 1);
  await db.query('delete from keepers');
  await db.query('delete from passages');
});

test('the prompt names the aside in place of the old tense rule', () => {
  assert.doesNotMatch(PORTRAIT_SYSTEM, /Never claim what they have not done/);
  assert.match(
    PORTRAIT_SYSTEM,
    /A line their list marks open is not done: say it as open, with its day/
  );
  assert.match(PORTRAIT_SYSTEM, /\[L1\]/);
});

test('a truth resting only on open items is kept as open; any other is not marked, none is dropped', () => {
  const truth = (spoken: string, about: string[]) => ({
    spoken,
    confidence: 'high' as const,
    because: [],
    about
  });
  const checked = checkClaims(
    {
      chapters: [
        {
          id: 'people',
          title: 'People',
          opener: 'Your people.',
          truths: [
            truth('You are drafting the bad news for Hal.', ['P1', 'L1']),
            truth('You sent Hal the rota.', ['L2']),
            truth('Hal and the yard work run through you.', ['P1', 'R1', 'L1'])
          ]
        },
        {
          id: 'work',
          title: 'Work',
          opener: 'Your work.',
          truths: [
            truth('The timber quote is yours to send.', ['[l1]']),
            truth('Hal matters.', ['P1'])
          ]
        }
      ],
      focus: { ask: 'What next?', options: [] },
      close: 'Bye.'
    },
    new Set(),
    new Set(['L1'])
  );
  const people = checked.chapters[0].truths;
  assert.equal(people.length, 3);
  assert.equal(people[0].open, true);
  assert.equal(people[1].open, undefined);
  assert.equal(people[2].open, undefined);
  const work = checked.chapters[1].truths;
  assert.equal(work[0].open, true);
  assert.equal(work[1].open, undefined);
  const reveal = assemble(null, checked, { L1: ['item:k:quote'], P1: ['e:hal'] });
  const byClaim = new Map(reveal.observations.map((o) => [o.claim, o]));
  const first = byClaim.get('You are drafting the bad news for Hal.') as {
    open?: true;
    about?: string[];
  };
  assert.equal(first.open, true);
  assert.deepEqual(first.about, ['e:hal', 'item:k:quote']);
  assert.equal((byClaim.get('Hal matters.') as { open?: true }).open, undefined);
});

test('Memory lists what rests on open items under Still open, apart from the rest', () => {
  const things = [
    { id: 'o:1', name: 'You are drafting the bad news for Hal', open: true as const },
    { id: 'o:2', name: 'Hal matters to you' }
  ];
  const { open, settled } = stillOpen(things);
  assert.deepEqual(
    open.map((t) => t.id),
    ['o:1']
  );
  assert.deepEqual(
    settled.map((t) => t.id),
    ['o:2']
  );
  assert.equal(STILL_OPEN.title, 'Still open');
});
