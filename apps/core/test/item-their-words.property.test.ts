// An item carries the other side's newest words (round 2b, Shape G): for any generated list where
// an item has evidence someone else wrote, that person's newest message is in the chat's prompt
// exactly once, fenced, whatever the user typed. No message gets a smaller list for how it opens.
// Every name and line here is invented.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addDays, dayOf, type AccessChoice } from '@uuli/contract';
import { useThrowawayHome } from './home.ts';
import { ownAxes } from './fake-embed.ts';
import { anyWording, forAll, seedOf, type Rng } from './property/gen.ts';

const dir = useThrowawayHome('item-their-words', { closeMemory: true });

const { memory } = await import('@uuli/memory');
const { useEmbedder } = await import('@uuli/models');
const { chatPrompt } = await import('../src/lib/server/ask.ts');
const { theirNewest } = await import('../src/lib/server/truth/sheet.ts');

useEmbedder(ownAxes());
const mem = await memory();
const agent = { cli: 'claude' as const, profileDir: `${dir}/login` };
await mem.setSetting('access', {
  aiReadsText: true,
  sources: {},
  folders: [],
  agent
} satisfies AccessChoice);

// A chat reads the clock as it is, so the world is laid out from now.
const NOW = new Date();
const PEOPLE = ['Wren Hale', 'Ossian Pike', 'Teodora Lund', 'Bram Okafor'] as const;
const TITLES = [
  'Bring the long ladder to the barn',
  'Send the chair quote',
  'Book the van for the market',
  'Collect the glazed bowls',
  'Return the tile saw',
  'Water the courtyard figs',
  'Drop the spare keys round'
];
const LINES = [
  'The gate code changed, so ring when you are outside',
  'Bring it round the back, the front door sticks',
  'Ask for Mo at the yard office when you get there',
  'Any time in the morning works, we open early',
  'Leave it with the neighbour if nobody answers',
  'Park on the lane, the drive is being dug up'
];
/** How the user might start: anything, then perhaps a time. */
const TIMES = ['', ' tomorrow', ' this week', ' next week', ' on Saturday'];

/** A word made of letters only, unique to a message, so each one is counted alone. */
const mark = (n: number) =>
  `ref ${String.fromCharCode(97 + (n % 26))}${String.fromCharCode(97 + (Math.floor(n / 26) % 26))}k`;

interface Msg {
  id: string;
  text: string;
  at: Date;
  mine: boolean;
  who: string;
}
interface Item {
  id: string;
  kind: string;
  title: string;
  who: string;
  dueDay: string | null;
  msgs: Msg[];
}

function genCase(r: Rng, index: number): { items: Item[]; question: string } {
  let n = index * 40;
  const titles = r.pickN(TITLES, r.int(3, 6));
  const items = titles.map((title, i): Item => {
    const who = r.pick(PEOPLE);
    const msgs = Array.from({ length: r.int(1, 3) }, (): Msg => {
      const at = new Date(NOW.getTime() - r.int(1, 120) * 3_600_000);
      return {
        id: `m${index}-${n}`,
        text: `${r.pick(LINES)}, ${mark(n++)}`,
        at,
        mine: r.chance(0.35),
        who
      };
    });
    const day = r.int(-1, 9);
    const due = r.chance(0.25) ? null : addDays(dayOf(NOW), day);
    return {
      id: `k${index}-${i}`,
      kind: r.pick(['ask', 'promise', 'plan']),
      title,
      who,
      dueDay: due,
      msgs
    };
  });
  return { items, question: `${anyWording(r)}${r.pick(TIMES)}` };
}

async function seed(items: Item[]): Promise<void> {
  await mem.db.query('delete from keepers');
  await mem.db.query('delete from passages');
  for (const k of items) {
    await mem.db.query(
      `insert into keepers (id, kind, title, who, app, conversation, due_day, status, evidence,
         found, committed, title_by)
       values ($1, $2, $3, $4, 'Messages', $4, $5, 'open', $6, $7, $8, 'them')`,
      [
        k.id,
        k.kind,
        k.title,
        k.who,
        k.dueDay,
        JSON.stringify(k.msgs.map((m) => m.id)),
        new Date(NOW.getTime() - 6 * 86_400_000).toISOString(),
        k.kind === 'promise'
      ]
    );
    await mem.upsertPassages(
      k.msgs.map((m) => ({
        id: `msg:${m.id}`,
        source: 'messages',
        kind: 'message',
        item: `messages:${m.id}`,
        title: `Messages, with ${m.who}`,
        text: m.text,
        at: m.at.toISOString(),
        from_me: m.mine,
        who: m.mine ? null : m.who,
        conversation: m.who,
        app: 'Messages'
      }))
    );
  }
}

/** The newest message on an item that the user did not write, or null. */
const newestOf = (k: Item): Msg | null =>
  k.msgs.filter((m) => !m.mine).sort((a, b) => b.at.getTime() - a.at.getTime())[0] ?? null;

const count = (hay: string, needle: string) => hay.split(needle).length - 1;

test('their newest message on each item reaches the prompt exactly once, for any wording', async () => {
  await forAll(seedOf('item-their-words'), 30, genCase, async ({ items, question }) => {
    await seed(items);
    const p = await chatPrompt({ question });
    for (const k of items) {
      const newest = newestOf(k);
      if (!newest) continue;
      const n = count(p.text, newest.text);
      if (n !== 1) return `"${k.title}": their newest line is in the prompt ${n} times`;
    }
    return true;
  });
});

test('the newest is by the evidence ids and the clock: never the user, never a later message', async () => {
  await mem.db.query('delete from keepers');
  await mem.db.query('delete from passages');
  const item: Item = {
    id: 'k-one',
    kind: 'ask',
    title: 'Return the tile saw',
    who: 'Wren Hale',
    dueDay: null,
    msgs: [
      {
        id: 'a',
        text: 'Older from her',
        at: new Date(NOW.getTime() - 9e6),
        mine: false,
        who: 'Wren Hale'
      },
      {
        id: 'b',
        text: 'Newest from her',
        at: new Date(NOW.getTime() - 3e6),
        mine: false,
        who: 'Wren Hale'
      },
      {
        id: 'c',
        text: 'My own, newer still',
        at: new Date(NOW.getTime() - 1e6),
        mine: true,
        who: 'Wren Hale'
      },
      {
        id: 'd',
        text: 'Sent after now',
        at: new Date(NOW.getTime() + 9e6),
        mine: false,
        who: 'Wren Hale'
      }
    ]
  };
  await seed([item]);
  const got = await theirNewest(['k-one'], NOW);
  assert.equal(got.get('k-one')?.text, 'Newest from her');
  assert.equal(got.get('k-one')?.id, 'msg:b');
});

test('a change can answer with the item as it now stands, their newest words fenced', async () => {
  const { itemLineNow } = await import('../src/lib/server/recall/sheet-lines.ts');
  const { openGate } = await import('../src/lib/server/gate/index.ts');
  const item: Item = {
    id: 'k-now',
    kind: 'promise',
    title: 'Collect the glazed bowls',
    who: 'Teodora Lund',
    dueDay: addDays(dayOf(NOW), 2),
    msgs: [
      {
        id: 'n1',
        text: 'Come to the side gate, the shop is shut',
        at: new Date(NOW.getTime() - 4e6),
        mine: false,
        who: 'Teodora Lund'
      }
    ]
  };
  await seed([item]);
  const line = await itemLineNow('k-now', await openGate('chat'), NOW);
  assert.ok(line, 'the line is there');
  assert.deepEqual(
    line.theirs?.map((t) => t.words),
    ['Collect the glazed bowls', 'Come to the side gate, the shop is shut']
  );
  assert.equal(line.cite, 'ahead:keeper:k-now', 'cited as every sheet line is');
  assert.equal(await itemLineNow('no-such-item', await openGate('chat'), NOW), null);
});
