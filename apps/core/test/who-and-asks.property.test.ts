// Who someone is and what a reveal line asks, by property over generated wordings: no code reads
// a relationship word or a question's wording. A telling's `kind` decides whether it agrees with
// the People page, whatever its word; a reveal reading keeps a kind only from the closed list; a
// line's question is answered by Yes and No only when its AI said it expects them, and a moment
// survives only when it gives a question. Change the field and the outcome changes. Every word
// here is invented.
// docs/decisions/2026-12-09_who-someone-is-lives-in-one-place.md
import { test } from 'node:test';
import { RELATION_KINDS, type Claim, type RevealAsk, type SubjectId } from '@uuli/contract';
import { anyWording, forAll, seedOf } from './property/gen.ts';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('who-and-asks');

const { roleFrom } = await import('#lib/server/truth/relation.ts');
const { checkRelations } = await import('#lib/server/reveal/relations.ts');
const { askOf, checkClaims } = await import('#lib/server/reveal/write.ts');
const { answerWords } = await import('#lib/server/reveal-answers.ts');

const SUBJECT = 'e:p-wren0000001' as SubjectId;

/** One relation claim, as the slot keeps it. */
function relationClaim(
  from: 'told' | 'people-page',
  value: { relation: string; kind?: string },
  seq: number
): Claim {
  return {
    id: `c:${from}-${seq}` as Claim['id'],
    subject: SUBJECT,
    about: [],
    slot: 'person.relation',
    value,
    text: '',
    words: null,
    wordsBy: null,
    source: 'you',
    origin: from === 'told' ? 'told' : 'people-page',
    force: 'settles',
    bound: 'sure',
    status: 'standing',
    saidAt: `2026-12-0${seq}T10:00:00.000Z`,
    validFrom: null,
    validTo: null,
    over: null,
    question: null,
    confidence: null,
    evidence: [],
    receipts: [],
    seq
  } as Claim;
}

test("a telling's kind, never its word, says whether it agrees with the People page", async () => {
  await forAll(
    seedOf('kind decides'),
    200,
    (r) => ({
      word: anyWording(r),
      kind: r.pick(RELATION_KINDS),
      page: r.pick(RELATION_KINDS)
    }),
    ({ word, kind, page }) => {
      const said = word.slice(0, 40);
      const told = relationClaim('told', { relation: said, kind }, 1);
      const onPage = relationClaim('people-page', { relation: page }, 2);
      const role = roleFrom(SUBJECT, [told, onPage]);
      if (role.unsure !== (kind !== page)) return `unsure should be ${kind !== page}`;
      if (!role.unsure && (role.is !== said || role.kind !== kind))
        return 'the told word is named, with its kind';
      // The same telling with no kind is never read for one: only the same words agree.
      const bare = roleFrom(SUBJECT, [relationClaim('told', { relation: said }, 1), onPage]);
      return bare.unsure === (said.trim().toLowerCase() !== page) || 'no kind read';
    }
  );
});

test('a reveal reading keeps a kind only from the closed list, whatever it says', async () => {
  await forAll(
    seedOf('reveal kind'),
    100,
    (r) => ({ kind: r.chance(0.5) ? r.pick(RELATION_KINDS) : anyWording(r), said: anyWording(r) }),
    ({ kind, said }) => {
      const [kept] = checkRelations(
        [{ person: 'P1', is: 'their word', kind, said, speaker: 'contact', basis: 'explicit' }],
        { P1: [SUBJECT] },
        { P1: [{ words: said, speaker: 'contact' }] }
      );
      if (!kept) return 'the reading cited a line it was given';
      const closed = (RELATION_KINDS as readonly string[]).includes(kind);
      return closed ? kept.kind === kind || 'kind kept' : kept.kind === undefined || 'kind dropped';
    }
  );
});

test('a question is answered by the buttons only when its AI said yes or no, in any wording', async () => {
  await forAll(
    seedOf('reveal ask'),
    200,
    (r) => ({
      ask: { text: anyWording(r), expects: r.pick(['yes_no', 'open'] as const) } as RevealAsk,
      typed: anyWording(r),
      button: r.pick(['yes', 'no'] as const)
    }),
    ({ ask, typed, button }) => {
      const pressed = answerWords(ask, { button });
      const want =
        ask.expects === 'yes_no' ? `${ask.text} ${button === 'yes' ? 'Yes.' : 'No.'}` : null;
      if (pressed !== want) return `button: ${pressed}`;
      // Their own words are kept as they typed them, after the question.
      return answerWords(ask, { words: typed }) === `${ask.text} ${typed}`.slice(0, 280);
    }
  );
});

test('a moment stays in the reveal only when its truth gives a question, ending in "?" or not', async () => {
  await forAll(
    seedOf('moment asks'),
    100,
    (r) => ({
      spoken: `${anyWording(r)}${r.chance(0.5) ? '?' : '.'}`,
      asks: r.chance(0.5),
      expects: r.pick(['yes_no', 'open'] as const)
    }),
    ({ spoken, asks, expects }) => {
      const question = asks ? { text: spoken, expects } : undefined;
      const out = checkClaims(
        {
          chapters: [
            {
              id: 'people',
              title: 'People',
              opener: 'x',
              truths: [
                {
                  spoken,
                  confidence: 'high',
                  because: [],
                  about: ['M1'],
                  ...(question ? { question } : {})
                }
              ]
            }
          ],
          focus: { ask: 'x', options: [] },
          close: 'x'
        },
        new Set(['M1'])
      );
      const kept = out.chapters[0]?.truths[0];
      if (!!kept !== asks) return `kept should be ${asks}`;
      return !kept || askOf(kept)?.expects === expects || 'its question is kept as given';
    }
  );
});
