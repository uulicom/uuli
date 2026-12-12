// What Uuli forms itself, written as claims through `apply` (docs/decisions/2026-12-07_one-truth-
// layer.md): the reveal's headline and its lines as built text, the lines the user told Uuli, and
// list items and what later messages say about them. Each claim has a subject id. The reveal's,
// the Mirror's and topics' own lines are kept in `findings.ts`; each writer finds its own earlier
// claim by its handle, never by words.
import { createHash } from 'node:crypto';
import type { Claim, ClaimId, ClaimSource, EventId, Reveal, SubjectId } from '@uuli/contract';
import { memory, type Db, type Tx } from '@uuli/memory';
import { sentencesOf } from '#lib/truth/sentences.ts';
import { personId } from '../processors/people.ts';
import { apply, type NewClaim, type TruthOp } from './apply.ts';
import { normalized } from './findings.ts';

/**
 * The handle a line in the user's own words is kept under (`you:`), or a line a chat learned
 * (`chat:`): from the words themselves, lowercased and without punctuation, so the same words told
 * again are one line with every telling on it. Only the writer gathers tellings by it; no
 * correction is ever bound by it.
 */
export const toldHandle = (words: string, kind: 'you' | 'chat' = 'you'): string =>
  `${kind}:${createHash('sha1').update(normalized(words)).digest('hex').slice(0, 16)}`;

/** A line told again: its claim gains the telling, so Remove takes every telling's event. */
export async function toldAgain(claim: Claim, event: EventId): Promise<void> {
  if (!claim.evidence.includes(event)) await reviseTellings(claim, [...claim.evidence, event]);
}

/**
 * A line's tellings (and receipts) revised in place: a telling joined or taken back, a deleted
 * chat's receipt named by its day. Inside `tx` when given (a chat's delete).
 */
export async function reviseTellings(
  claim: Pick<Claim, 'id'>,
  evidence: readonly string[],
  receipts?: Claim['receipts'],
  tx?: Tx
): Promise<void> {
  await (
    await memory()
  ).reviseClaim(claim.id, { evidence: [...evidence], ...(receipts ? { receipts } : {}) }, tx);
}

/** The key the reveal's headline is built under, one part per sentence. */
export const HEADLINE = 'reveal:headline';

/** The key a reveal chapter's subtitle or opener is built under. */
export const chapterKey = (id: string) => `reveal:chapter:${id}`;

/**
 * The reveal's headline as built text: each sentence a claim of the reveal's, about what the lines
 * it cites are about, and a part resting on it first and then on the claims the sentence cites
 * (`cites[n]`), so "That's wrong" on a sentence replaces that claim by id, and a correction to a
 * line it cites makes it stale. The last headline's claims are retired.
 */
export async function formHeadline(
  reveal: Pick<Reveal, 'headline'>,
  at = new Date(),
  cites: readonly (readonly ClaimId[])[] = []
): Promise<void> {
  const mem = await memory();
  const old = (
    await mem.claims({ sources: ['uuli.reveal'], statuses: ['standing', 'contested'] })
  ).filter((c) => c.handle?.startsWith('headline:'));
  const sentences = sentencesOf(reveal.headline);
  const cited = [...new Set(cites.flat())];
  const aboutOf = new Map(
    (cited.length ? await mem.claims({ ids: cited }) : []).map((c) => [c.id, c.about])
  );
  const done = await apply(
    'reveal',
    [
      ...old.map((c): TruthOp => ({ op: 'retire', target: c.id })),
      ...sentences.map((text, n): TruthOp => ({
        op: 'add',
        claim: {
          subject: 'self',
          about: [...new Set((cites[n] ?? []).flatMap((id) => aboutOf.get(id) ?? []))],
          text,
          source: 'uuli.reveal',
          force: 'states',
          bound: 'sure',
          saidAt: at.toISOString(),
          handle: `headline:${n}`
        }
      }))
    ],
    { now: at }
  );
  const added = await mem.claims({ ids: done.added });
  const of = new Map(added.map((c) => [c.handle, c.id]));
  await mem.setRendering({
    key: HEADLINE,
    parts: sentences.flatMap((text, n) => {
      const id = of.get(`headline:${n}`);
      return id ? [{ text, rests_on: [id, ...new Set(cites[n] ?? [])] }] : [];
    }),
    builtSeq: await mem.truthSeq(),
    builtAt: at.toISOString()
  });
}

/**
 * A new reveal checked against what stands, then built as text that cites (decision 2026-12-07):
 * each observation finds the claim it was kept as by its finding's handle (`handles`, in the
 * observations' order, from `formFindings`) and carries its id. An observation whose claim the user already replaced
 * says a corrected thing again, so it is dropped, with every headline sentence and chapter opener
 * that cites it. The headline and each chapter's subtitle or opener are written as renderings
 * resting on the claims they cite; one the AI did not cite rests on every observation of its
 * chapter (the headline: of the reveal), so it goes stale early, never late. Gives the reveal as
 * it is to be saved.
 */
export async function formReveal(
  reveal: Reveal,
  handles: readonly (string | null)[],
  at = new Date()
): Promise<Reveal> {
  const mem = await memory();
  const { heldUnder } = await import('./now.ts');
  const held = await heldUnder(handles.filter((h): h is string => !!h));
  const claimOf = new Map<string, ClaimId>();
  const dropped = new Set<string>();
  reveal.observations.forEach((o, i) => {
    const handle = handles[i];
    const h = handle ? held.get(handle) : undefined;
    if (!h) return;
    if (h.claim.status === 'superseded') dropped.add(o.id);
    else claimOf.set(o.id, h.claim.id);
  });
  const observations = reveal.observations
    .filter((o) => !dropped.has(o.id))
    .map((o) => (claimOf.has(o.id) ? { ...o, claimId: claimOf.get(o.id) } : o));
  const claimsOf = (ids: readonly string[]) =>
    ids.flatMap((id) => (claimOf.has(id) ? [claimOf.get(id)!] : []));
  const every = claimsOf(observations.map((o) => o.id));
  // The headline: a sentence that cites a dropped observation goes with it.
  const sentences = sentencesOf(reveal.headline);
  const cited = reveal.headlineRestsOn;
  const keep = sentences
    .map((text, n) => ({ text, cites: cited?.[n] ?? [] }))
    .filter((s) => !s.cites.some((id) => dropped.has(id)));
  const headline = keep.map((s) => s.text).join(' ');
  await formHeadline(
    { headline },
    at,
    keep.map((s) => (s.cites.length ? claimsOf(s.cites) : every))
  );
  // Each chapter's subtitle (or its spoken opener) as built text. One that cites a dropped line
  // says it too: the chapter keeps only its title.
  const opener = (id: string) =>
    reveal.script.find((b) => b.kind === 'chapter' && b.chapterId === id)?.text;
  const silenced = new Set(
    (reveal.chapters ?? [])
      .filter((c) => (c.restsOn ?? []).some((id) => dropped.has(id)))
      .map((c) => c.id)
  );
  const chapters = reveal.chapters?.map((c) => ({
    ...c,
    observationIds: c.observationIds.filter((id) => !dropped.has(id)),
    ...(c.restsOn ? { restsOn: c.restsOn.filter((id) => !dropped.has(id)) } : {}),
    ...(silenced.has(c.id) ? { subtitle: undefined } : {})
  }));
  const old = (await mem.renderings('reveal:chapter:')).map((r) => r.key);
  if (old.length) await mem.deleteRenderings(old);
  for (const c of reveal.chapters ?? []) {
    const text = c.subtitle ?? opener(c.id);
    if (!text || silenced.has(c.id)) continue;
    const rests = c.restsOn?.length ? claimsOf(c.restsOn) : claimsOf(c.observationIds);
    await mem.setRendering({
      key: chapterKey(c.id),
      parts: [{ id: c.id, text, rests_on: [...new Set(rests)] }],
      builtSeq: await mem.truthSeq(),
      builtAt: at.toISOString()
    });
  }
  // Memory's map finds each observation's claim by id, and a dropped one is not on it.
  for (const o of observations)
    if (o.claimId)
      await mem.db.query(
        `update nodes set facts = coalesce(facts, '{}'::jsonb) || jsonb_build_object('claim', $2::text)
         where id = $1`,
        [`o:${o.id}`, o.claimId]
      );
  if (dropped.size) await mem.deleteNodes([...dropped].map((id) => `o:${id}`));
  const script = reveal.script
    .filter((b) => !(b.observationId && dropped.has(b.observationId)))
    .map((b) =>
      b.kind === 'chapter' && b.chapterId && silenced.has(b.chapterId)
        ? { ...b, text: reveal.chapters?.find((c) => c.id === b.chapterId)?.title ?? b.text }
        : b
    );
  return {
    ...reveal,
    headline,
    headlineRestsOn: keep.map((s) => s.cites.filter((id) => !dropped.has(id))),
    observations,
    ...(chapters ? { chapters } : {}),
    script
  };
}

/**
 * A line the user told Uuli (Remember this, a fact on What matters, an answer), as their claim.
 * Gives its id, or null when their own rules kept it out.
 */
export async function toldClaim(
  words: string,
  opts: {
    handle?: string;
    subject?: SubjectId;
    about?: string[];
    now?: Date;
    action?: string;
    /** Its tellings: the logged events it rests on. */
    evidence?: EventId[];
    receipts?: { source: string; detail: string }[];
    /** When it was first said, when that is not now (an import). */
    saidAt?: string;
    /** Where it was brought in from (an import), which keeps it out of What they told Uuli. */
    origin?: string;
  } = {}
): Promise<{ claim: ClaimId; change: number | null } | null> {
  const done = await apply(
    opts.action ?? 'told',
    [
      {
        op: 'add',
        claim: {
          subject: opts.subject ?? 'self',
          about: opts.about ?? [],
          text: words,
          words,
          wordsBy: 'you',
          source: 'you',
          force: 'settles',
          bound: 'sure',
          evidence: opts.evidence ?? [],
          receipts: opts.receipts ?? [],
          ...(opts.saidAt ? { saidAt: opts.saidAt, validFrom: opts.saidAt } : {}),
          ...(opts.origin ? { origin: opts.origin } : {}),
          handle: opts.handle ?? null
        }
      }
    ],
    { now: opts.now }
  );
  return done.added[0] ? { claim: done.added[0], change: done.change } : null;
}

/**
 * The person a message came from, by thing id: the entity that holds the message's own handle
 * (never its group's), else the id the people processor gives that handle (`personId`). Null for
 * the user's own message or one with no handle.
 */
export async function personOfMessage(db: Db, msgId: string): Promise<string | null> {
  const r = await db.query<{ handles: string[]; conversation: string | null; grp: boolean | null }>(
    `select handles, body->>'conversation' as conversation, (body->>'group')::boolean as grp
     from events where id = 'messages:' || $1`,
    [msgId]
  );
  const e = r.rows[0];
  if (!e) return null;
  const own = e.handles.find((h) => !(e.grp && h === e.conversation));
  if (!own) return null;
  const known = await db.query<{ id: string }>(
    `select id from nodes where type = 'entity' and facts->'handles' ? $1 order by id limit 1`,
    [own]
  );
  return known.rows[0]?.id ?? personId(own);
}

/** Who said a line about an item: the user, or the person by id; null when no one can be named. */
export const sourceOf = (fromMe: boolean, person: string | null): ClaimSource | null =>
  fromMe ? 'you' : person ? `person:${person}` : null;

/**
 * A list item the watcher found, as a claim of its asker's (or the user's own): what was asked or
 * said, in the sender's words, about the item. Fills `keepers.person` from the message, so the
 * truth layer knows who is entitled to settle it.
 */
export async function itemFound(
  db: Db,
  item: { id: string; kind: string; title: string; titleBy: string },
  msg: { id: string; fromMe: boolean; at: string; text: string },
  origin = 'messages'
): Promise<void> {
  const person = msg.fromMe ? null : await personOfMessage(db, msg.id);
  if (person) await db.query(`update keepers set person = $2 where id = $1`, [item.id, person]);
  const source = sourceOf(msg.fromMe, person);
  if (!source) return;
  const asks = item.kind === 'ask' || item.kind === 'support';
  await apply('found', [
    {
      op: 'add',
      claim: {
        subject: `item:${item.id}`,
        about: person ? [person] : [],
        text: item.title,
        words: msg.text.slice(0, 600),
        wordsBy: msg.fromMe ? 'you' : 'them',
        source,
        origin,
        force: asks ? 'asks' : 'states',
        bound: 'sure',
        saidAt: msg.at
      }
    }
  ]);
}

/**
 * What a later message says about an item, as a claim, and `settle` decides: the asker's own
 * "never mind" or "done" settles their ask, the user's "done" settles theirs, a thanks or a line
 * that only names it opens the question ("Looks done?"), and a change with no new value is said
 * beside the item. `bound` is `unsure` when the message named more than one item.
 */
export async function itemSaid(
  db: Db,
  item: string,
  msg: { id: string; fromMe: boolean; at: string; text: string },
  said:
    | { slot: 'item.status'; value: { status: 'done' | 'dismissed' | 'open' } }
    | { slot: 'item.due'; value: { due: { at: string } | { day: string } | null } }
    | { slot: 'item.owner'; value: { owner: 'you' | 'them' } }
    | { slot: null; text: string },
  opts: { force?: NewClaim['force']; bound?: NewClaim['bound']; origin?: string } = {}
): Promise<void> {
  const r = await db.query(`select 1 from keepers where id = $1`, [item]);
  if (!r.rows.length) return;
  const person = msg.fromMe ? null : await personOfMessage(db, msg.id);
  const source = sourceOf(msg.fromMe, person);
  if (!source) return;
  const text =
    said.slot === null
      ? said.text
      : said.slot === 'item.status'
        ? `${msg.fromMe ? 'You' : 'They'} said it is ${said.value.status === 'open' ? 'still open' : said.value.status}.`
        : said.slot === 'item.owner'
          ? `${msg.fromMe ? 'You' : 'They'} said you will do it.`
          : `${msg.fromMe ? 'You' : 'They'} gave it a new date.`;
  await apply('message', [
    {
      op: 'add',
      claim: {
        subject: `item:${item}`,
        ...(said.slot ? { slot: said.slot, value: said.value as NewClaim['value'] } : {}),
        about: person ? [person] : [],
        text,
        words: msg.text.slice(0, 600),
        wordsBy: msg.fromMe ? 'you' : 'them',
        source,
        origin: opts.origin ?? 'messages',
        force: opts.force ?? 'settles',
        bound: opts.bound ?? 'sure',
        saidAt: msg.at
      }
    }
  ]);
}

/**
 * A line the user removed from what they told Uuli: the claims kept under these handles are
 * retired, as one action. Nothing when none stands.
 */
export async function retireHandles(handles: string[], action = 'removed'): Promise<number | null> {
  if (!handles.length) return null;
  const found = await (await memory()).claims({ handles, statuses: ['standing', 'contested'] });
  if (!found.length) return null;
  return (
    await apply(
      action,
      found.map((c) => ({ op: 'retire', target: c.id }))
    )
  ).change;
}

/** Runs a truth write beside a list row's, so a failure is logged and never costs the row. */
export async function beside(what: string, job: () => Promise<unknown>): Promise<void> {
  await job().catch((e: unknown) => console.error(`uuli: could not write ${what} as claims`, e));
}
