// What the user tells Uuli, by property over generated tellings
// (docs/decisions/2026-12-09_what-you-tell-uuli-is-kept-in-your-words.md). A note keeps `because`
// as typed, every figure and currency sign in it, whatever the AI's own sentence dropped. A
// correction always leaves a visible line of the user's, linked to what it replaced. A style for
// one reader is never used for another, and a style for a group reaches each member of it, by who
// they are to the user. Any wording, any language. Every person, amount and word here is invented.
import assert from 'node:assert/strict';
import { before, beforeEach, test } from 'node:test';
import { DIM } from './fake-embed.ts';
import { anyWording, forAll, seedOf, type Rng } from './property/gen.ts';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('tell-property', { closeMemory: true });

const { memory } = await import('@uuli/memory');
const { useEmbedder } = await import('@uuli/models');
const { keepNotes } = await import('../src/lib/server/noted.ts');
const { keepStyle, noteOf } = await import('../src/lib/server/live/note-tool.ts');
const { learnedList } = await import('../src/lib/server/learned.ts');
const { apply } = await import('../src/lib/server/truth/apply.ts');
const { standing } = await import('../src/lib/server/truth/now.ts');
const { readPicture } = await import('../src/lib/server/picture/index.ts');
const { voiceRules } = await import('../src/lib/server/picture/effects.ts');
const { voiceContext } = await import('../src/lib/server/writing/context.ts');
const { openGate } = await import('../src/lib/server/gate/index.ts');
const { openReaders } = await import('../src/lib/server/gate/reader.ts');
const { setRelation } = await import('../src/lib/server/truth/slots.ts');

// Each text its own direction, so nothing is near anything by meaning.
const axes = new Map<string, number>();
before(() =>
  useEmbedder(async (texts) =>
    texts.map((t) => {
      if (!axes.has(t)) axes.set(t, axes.size % DIM);
      return Array.from({ length: DIM }, (_, i) => (i === axes.get(t) ? 1 : 0));
    })
  )
);

beforeEach(async () => {
  const db = (await memory()).db;
  await db.query(`delete from claims`);
  await db.query(`delete from guardrails where builtin = false`);
});

const NOW = new Date('2026-11-18T10:00:00Z');
const CURRENCY = ['£', '€', '$', '₹', '¥'];
const PEOPLE = ['Wren Hollis', 'Tobiah Quell', 'Marisol Vance', 'Ilse Brack', 'Pell Odaro'];

/** An amount as someone might type it: "£45", "45 livres", "12.50€", "1,200". */
function amount(r: Rng): string {
  const n = r.chance(0.3) ? `${r.int(1, 9)},${r.int(100, 999)}` : String(r.int(2, 999));
  const figure = r.chance(0.3) ? `${n}.${r.int(10, 99)}` : n;
  const sign = r.pick(CURRENCY);
  return r.pick([`${sign}${figure}`, `${figure}${sign}`, `${figure} ${sign}`, figure]);
}

/** A telling with an amount in it, and the AI's sentence for it, which may drop the amount. */
function telling(r: Rng): { because: string; text: string; amount: string } {
  const sum = amount(r);
  const who = r.pick(PEOPLE).split(' ')[0];
  const because = r.shuffle([anyWording(r), `${who} ${sum}`, anyWording(r)]).join(' ');
  const text = r.pick([`I paid ${who} ${sum}.`, `I paid ${who} for it.`, anyWording(r)]);
  return { because, text, amount: sum };
}

/** The figures and currency signs in some words. */
const figures = (t: string) => t.match(/\p{Sc}|\p{N}+(?:[.,]\p{N}+)*/gu) ?? [];

let line = 0;
/** A chat line of the user's, so a note can be kept against it. */
async function userLine(text: string): Promise<string> {
  const id = `l-${++line}`;
  const db = (await memory()).db;
  await db.query(`insert into chats (id, title) values ($1, 'Tell') on conflict do nothing`, [
    `c-${id}`
  ]);
  await db.query(`insert into chat_messages (id, chat_id, role, text) values ($1, $2, 'you', $3)`, [
    id,
    `c-${id}`,
    text
  ]);
  return id;
}

test('a note keeps because as typed, every figure and currency sign included', async () => {
  await forAll(seedOf('tell-because'), 40, telling, async (t) => {
    // Each telling on its own: one whose AI sentence reads exactly as an earlier one's continues
    // that claim (a hand-off: its words should be the newer ones), which is not what this checks.
    await (await memory()).db.query(`delete from claims`);
    const note = noteOf({ text: t.text }, t.because);
    if (!note) return 'no note';
    // The AI's sentence is kept as it wrote it; the figures are safe in their words beside it.
    const [kept] = await keepNotes(
      await userLine(t.because),
      [{ text: note.text, because: note.because }],
      NOW
    );
    if (!kept) return 'nothing kept';
    const [mine] = await standing({ handles: [kept.id], sources: ['you'] });
    if (!mine) return 'no claim of theirs';
    // Kept exactly as typed: no code rewrites a day word (`you-told.ts`).
    if (mine.words !== t.because) return `words were "${mine.words}"`;
    for (const f of figures(t.because)) if (!mine.words.includes(f)) return `their words lost ${f}`;
    return true;
  });
});

test("a correction always leaves a visible line of the user's, linked to what it replaced", async () => {
  await forAll(
    seedOf('tell-correction'),
    25,
    (r) => ({ guess: `${anyWording(r)} (${r.int(1, 9999)})`, said: anyWording(r) }),
    async (c) => {
      const done = await apply('test', [
        {
          op: 'add',
          claim: {
            subject: 'self',
            text: c.guess,
            source: 'uuli.reveal',
            force: 'states',
            bound: 'sure'
          }
        }
      ]);
      const guess = done.added[0];
      const recall = {
        evidence: [{ n: 1, cite: `claim:${guess}`, text: '' }]
      } as unknown as Parameters<typeof import('../src/lib/server/noted.ts').noteOut>[0];
      const { noteOut } = await import('../src/lib/server/noted.ts');
      const note = noteOf({ text: c.said, fixes: 1 }, c.said)!;
      await keepNotes(await userLine(c.said), [noteOut(recall, note)], NOW);
      const rows = await learnedList();
      const row = rows.find((r) => r.replaced?.some((p) => p.claim === guess));
      if (!row) return 'no told row links to what it replaced';
      if (row.held || !row.words) return 'the row shows nothing';
      if (!row.replaced!.some((p) => p.claim === guess && p.text === c.guess))
        return 'the row does not say what it replaced';
      return true;
    }
  );
});

test('a style for one reader is used only for drafts to that reader', async () => {
  await forAll(
    seedOf('tell-style'),
    25,
    (r) => {
      const [to, other] = r.pickN(PEOPLE, 2);
      return { to, other, rule: `${anyWording(r)} ${r.int(1, 9999)}` };
    },
    async (s) => {
      const id = await keepStyle(s.rule, s.to, `write to ${s.to}: ${s.rule}`, NOW);
      if (!id) return 'no lesson';
      const voice = (await readPicture()).lines.flatMap((l) =>
        l.effects.flatMap((e) => (e.kind === 'voice' ? [{ rule: e.rule, who: e.who ?? null }] : []))
      );
      const as = (who: string) => ({ id: null, names: [who], group: null });
      if (!voiceRules(voice, as(s.to)).includes(s.rule)) return 'not used for its reader';
      if (voiceRules(voice, as(s.other)).includes(s.rule)) return `used for ${s.other}`;
      if (voiceRules(voice, null).includes(s.rule)) return 'used for a draft to no one';
      return true;
    }
  );
  assert.ok(true);
});

test('a style for a group reaches a draft to each member of it, by who they are to the user', async () => {
  // The kind the note tool's AI gave decides the group, never the word.
  await setRelation({
    who: 'Marisol Vance',
    relation: 'cousin',
    from: 'told',
    words: 'x',
    kind: 'family'
  });
  await setRelation({
    who: 'Pell Odaro',
    relation: 'manager',
    from: 'told',
    words: 'x',
    kind: 'colleague'
  });
  await keepStyle('Warm and loose, first names only', 'family', 'family: warm and loose', NOW);
  await keepStyle('Formal, no jokes at all', 'work', 'for work: formal, no jokes at all', NOW);
  const readers = await openReaders();
  const taught = async (who: string | null) => {
    const reader = who ? readers(who) : null;
    return (
      await voiceContext('a reply', 'texting', {
        ...(reader?.to === 'someone' ? { reader } : {}),
        gate: await openGate('make')
      })
    ).text;
  };
  const cousin = await taught('Marisol Vance');
  assert.match(cousin, /Warm and loose/);
  assert.doesNotMatch(cousin, /Formal, no jokes/);
  const manager = await taught('Pell Odaro');
  assert.match(manager, /Formal, no jokes/);
  assert.doesNotMatch(manager, /Warm and loose/);
  for (const who of ['Ilse Brack', null]) {
    const text = await taught(who);
    assert.doesNotMatch(text, /Warm and loose|Formal, no jokes/, String(who));
  }
});
