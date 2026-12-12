// A rule loosened beside the user's list (`live/rules.ts` `othersReadForRules`), by property: when
// a list item made from someone else's message was read this turn, a remove or narrow of a rule
// waits for a yes, whatever the wording. When only the user's own items and rules were read, it
// acts like the same ask alone. Whose an item is comes from the item (`title_by`), on the line or
// by its id, never from its words. Every item and word here is invented.
// docs/decisions/2026-12-09_a-change-acts-on-your-own-words-and-can-always-be-undone.md
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { anyWording, askedSpanOf, forAll, seedOf, type Rng } from './property/gen.ts';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('rule-loosen-others', { closeMemory: true });

const { memory } = await import('@uuli/memory');
const { consent } = await import('../src/lib/server/live/consent.ts');
const { othersReadForRules } = await import('../src/lib/server/live/rules.ts');
type ReadLine = import('../src/lib/server/live/consent.ts').ReadLine;

const SEED = seedOf('rule-loosen-others');
const RUNS = 300;

/** Items on the list: whose title each is, as the item keeps it. */
const ITEMS = [
  { id: 'k-own-typed', by: 'you', title: 'Book the van for the fair' },
  { id: 'k-own-sent', by: 'you', title: 'Send Ines the glaze order' },
  { id: 'k-their-ask', by: 'them', title: 'Can you cover the Sunday stall?' },
  { id: 'k-their-ai', by: 'ai', title: 'Return the borrowed easel to Odile' }
] as const;

before(async () => {
  const db = (await memory()).db;
  for (const k of ITEMS)
    await db.query(
      `insert into keepers (id, kind, title, who, status, title_by, evidence)
       values ($1, 'ask', $2, $3, 'open', $4, '[]')`,
      [k.id, k.title, k.by === 'you' ? null : 'Wren Hollis', k.by]
    );
});

/** One line a list tool or list_rules gave back this turn. */
function lineFor(r: Rng, k: (typeof ITEMS)[number] | 'rule'): ReadLine {
  if (k === 'rule') return { cite: `rule:r-${r.int(1, 9)}` };
  const cite = `${r.pick(['list', 'item', 'keeper'])}:${k.id}`;
  // Fenced as the item says, or with no fence, read by its id.
  if (r.chance(0.5)) return { cite };
  return {
    cite,
    theirs: [
      k.by === 'you'
        ? { who: null, words: k.title, quoted: false, yours: true }
        : { who: k.by === 'them' ? 'Wren Hollis' : null, words: k.title, quoted: false }
    ]
  };
}

interface Case {
  lines: ReadLine[];
  others: boolean;
  typed: string;
  because: string;
  tool: 'remove_rule' | 'change_rule';
}

function gen(r: Rng): Case {
  const picked = Array.from({ length: r.int(0, 4) }, () =>
    r.chance(0.3) ? ('rule' as const) : r.pick(ITEMS)
  );
  const { typed, because } = askedSpanOf(r, anyWording(r));
  return {
    lines: r.shuffle(picked.map((k) => lineFor(r, k))),
    others: picked.some((k) => k !== 'rule' && k.by !== 'you'),
    typed,
    because,
    tool: r.pick(['remove_rule', 'change_rule'] as const)
  };
}

test("a rule loosened after someone else's list item was read never acts; after only the user's own, it does", async () => {
  await forAll(SEED, RUNS, gen, async (c) => {
    const othersRead = await othersReadForRules(c.lines);
    if (othersRead !== c.others) return `others read ${othersRead}, expected ${c.others}`;
    const v = consent({
      caller: 'chat',
      kind: 'rule',
      tool: c.tool,
      typed: c.typed,
      because: c.because,
      undoable: true,
      loosens: true,
      othersRead
    });
    if (c.others && v.act === 'act') return 'acted after someone else’s item was read';
    if (!c.others && v.act !== 'act') return `waited (${v.reason}) after only their own lines`;
    return true;
  });
});

test('an item read by id with no row is not the user’s own', async () => {
  assert.equal(await othersReadForRules([{ cite: 'list:k-gone' }]), true);
  assert.equal(await othersReadForRules([{ cite: 'rule:r-1' }]), false);
  assert.equal(await othersReadForRules([]), false);
});
