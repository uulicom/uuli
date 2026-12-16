// The truth layer's store: claims, their links, text built from them and the changes made to them
// (docs/decisions/2026-12-07_one-truth-layer.md). `Memory` exposes these as its methods. Status and
// links change only through `writeTruth`, which the core's truth/apply.ts alone calls, in one
// transaction with the change's row.
import type {
  Claim,
  ClaimId,
  ClaimLink,
  ClaimStatus,
  JsonValue,
  LinkKind,
  Rendering,
  RenderingPart,
  TruthChange,
  TruthUndo
} from '@uuli/contract';
import type { Db, Tx } from './db.ts';

/** A claim to add: everything but the write order, which the table gives. */
export type ClaimInput = Omit<Claim, 'seq'>;

export interface ClaimQuery {
  ids?: string[];
  /** Writers' own names for what they formed (`Claim.handle`). */
  handles?: string[];
  /** Handles starting with this: one writer's own (`finding:`, `you:`). */
  handlePrefix?: string;
  subjects?: string[];
  /** Claims about any of these, as subject or in `about`. */
  touching?: string[];
  /** Slots; null in the list also takes prose claims. */
  slots?: (string | null)[];
  statuses?: ClaimStatus[];
  sources?: string[];
  limit?: number;
}

/** One action on what Uuli holds, written whole or not at all. */
export interface TruthWrite {
  action: string;
  at: Date;
  add: ClaimInput[];
  /** Status changes, each with what it was, for Undo. */
  statuses: { id: ClaimId; status: ClaimStatus; was: ClaimStatus }[];
  links: { add: ClaimLink[]; remove: ClaimLink[] };
  /** The change this one undoes; it is marked undone in the same transaction. */
  undoes?: number;
  /** Store dependent rows atomically with the new claims. */
  also?: (tx: Tx, added: ClaimInput[]) => Promise<void>;
}

interface ClaimRow {
  id: string;
  subject: string;
  about: string[];
  slot: string | null;
  value: JsonValue | null;
  text: string;
  words: string | null;
  words_by: string | null;
  source: string;
  origin: string | null;
  force: string;
  bound: string;
  status: string;
  said_at: Date;
  valid_from: Date | null;
  valid_to: Date | null;
  over: JsonValue | null;
  question: string | null;
  confidence: string | null;
  evidence: string[];
  receipts: { source: string; detail: string }[];
  handle: string | null;
  keys: string[] | null;
  seq: string | number;
}

const COLUMNS = `id, subject, about, slot, value, text, words, words_by, source, origin, force, bound,
  status, said_at, valid_from, valid_to, over, question, confidence, evidence, receipts, handle, keys,
  seq`;

/** A stored row as the contract's claim. Every value was checked by the table on the way in. */
function toClaim(r: ClaimRow): Claim {
  return {
    id: r.id as ClaimId,
    subject: r.subject as Claim['subject'],
    about: r.about,
    slot: r.slot as Claim['slot'],
    value: r.value,
    text: r.text,
    words: r.words,
    wordsBy: r.words_by as Claim['wordsBy'],
    source: r.source as Claim['source'],
    origin: r.origin,
    force: r.force as Claim['force'],
    bound: r.bound as Claim['bound'],
    status: r.status as ClaimStatus,
    saidAt: r.said_at.toISOString(),
    validFrom: r.valid_from?.toISOString() ?? null,
    validTo: r.valid_to?.toISOString() ?? null,
    over: r.over,
    question: r.question,
    confidence: r.confidence as Claim['confidence'],
    evidence: r.evidence as Claim['evidence'],
    receipts: r.receipts,
    handle: r.handle,
    keys: r.keys,
    seq: Number(r.seq)
  };
}

/** Claims that match every filter given, in the order they were said. */
export async function claims(db: Tx, q: ClaimQuery = {}): Promise<Claim[]> {
  const where: string[] = [];
  const params: unknown[] = [];
  const add = (clause: (n: number) => string, value: unknown) => {
    params.push(value);
    where.push(clause(params.length));
  };
  if (q.ids) add((n) => `id = any($${n})`, q.ids);
  if (q.handles) add((n) => `handle = any($${n})`, q.handles);
  if (q.handlePrefix) add((n) => `starts_with(handle, $${n})`, q.handlePrefix);
  if (q.subjects) add((n) => `subject = any($${n})`, q.subjects);
  if (q.touching) add((n) => `(subject = any($${n}) or about && $${n})`, q.touching);
  if (q.slots) {
    const named = q.slots.filter((s): s is string => s !== null);
    const prose = q.slots.includes(null);
    add((n) => `(slot = any($${n})${prose ? ' or slot is null' : ''})`, named);
  }
  if (q.statuses) add((n) => `status = any($${n})`, q.statuses);
  if (q.sources) add((n) => `source = any($${n})`, q.sources);
  params.push(q.limit ?? null);
  const r = await db.query<ClaimRow>(
    `select ${COLUMNS} from claims ${where.length ? 'where ' + where.join(' and ') : ''}
     order by said_at, seq limit $${params.length}`,
    params
  );
  return r.rows.map(toClaim);
}

/** The links touching any of these claims, either end; every link when none are named. */
export async function claimLinks(
  db: Tx,
  q: { ids?: string[]; kinds?: LinkKind[] } = {}
): Promise<ClaimLink[]> {
  const r = await db.query<{ from_id: string; to_id: string; kind: LinkKind }>(
    `select from_id, to_id, kind from claim_links
     where ($1::text[] is null or from_id = any($1) or to_id = any($1))
       and ($2::text[] is null or kind = any($2))
     order by from_id, to_id, kind`,
    [q.ids ?? null, q.kinds ?? null]
  );
  return r.rows.map((l) => ({ from: l.from_id as ClaimId, to: l.to_id as ClaimId, kind: l.kind }));
}

async function insertClaim(tx: Tx, c: ClaimInput): Promise<void> {
  await tx.query(
    `insert into claims (id, subject, about, slot, value, text, words, words_by, source, origin,
       force, bound, status, said_at, valid_from, valid_to, over, question, confidence, evidence,
       receipts, handle, keys)
     values ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16,
       $17::jsonb, $18, $19, $20, $21::jsonb, $22, $23)`,
    [
      c.id,
      c.subject,
      c.about,
      c.slot,
      c.value === null ? null : JSON.stringify(c.value),
      c.text,
      c.words,
      c.wordsBy,
      c.source,
      c.origin,
      c.force,
      c.bound,
      c.status,
      c.saidAt,
      c.validFrom,
      c.validTo,
      c.over === null ? null : JSON.stringify(c.over),
      c.question,
      c.confidence,
      c.evidence,
      JSON.stringify(c.receipts),
      c.handle ?? null,
      c.keys ?? null
    ]
  );
}

/**
 * Writes one action in one transaction: new claims, status changes, links, and its
 * `truth_changes` row with what Undo needs. Returns the change's seq.
 */
export async function writeTruth(db: Db, w: TruthWrite): Promise<number> {
  return db.transaction(async (tx) => {
    for (const c of w.add) await insertClaim(tx, c);
    for (const s of w.statuses)
      await tx.query(`update claims set status = $2 where id = $1`, [s.id, s.status]);
    for (const l of w.links.remove)
      await tx.query(`delete from claim_links where from_id = $1 and to_id = $2 and kind = $3`, [
        l.from,
        l.to,
        l.kind
      ]);
    for (const l of w.links.add)
      await tx.query(
        `insert into claim_links (from_id, to_id, kind) values ($1, $2, $3) on conflict do nothing`,
        [l.from, l.to, l.kind]
      );
    // A correction takes the source link with it. Never let an old search hit outlive its claim.
    const inactive = w.statuses.filter((s) => s.status !== 'standing').map((s) => 'ob:' + s.id);
    if (inactive.length)
      await tx.query("delete from passages where source='open-brain' and id=any($1)", [inactive]);
    if (!w.also) {
      for (const link of w.links.add) {
        if (
          link.kind === 'supersedes' &&
          w.add.some((c) => c.id === link.from && c.source === 'you')
        )
          await tx.query('update open_brain_rows set claim_id=$1 where claim_id=$2', [
            link.from,
            link.to
          ]);
      }
      if (w.undoes !== undefined)
        for (const link of w.links.remove) {
          if (
            link.kind === 'supersedes' &&
            w.statuses.some((s) => s.id === link.to && s.status === 'standing')
          )
            await tx.query('update open_brain_rows set claim_id=$1 where claim_id=$2', [
              link.to,
              link.from
            ]);
        }
    }
    await w.also?.(tx, w.add);
    if (w.undoes !== undefined)
      await tx.query(`update truth_changes set undone_at = $2 where seq = $1`, [
        w.undoes,
        w.at.toISOString()
      ]);
    const undo: TruthUndo = {
      added: w.add.map((c) => c.id),
      statuses: w.statuses.map((s) => ({ id: s.id, was: s.was })),
      links: { added: w.links.add, removed: w.links.remove }
    };
    const touched = [
      ...new Set([
        ...undo.added,
        ...undo.statuses.map((s) => s.id),
        ...[...w.links.add, ...w.links.remove].flatMap((l) => [l.from, l.to])
      ])
    ];
    const r = await tx.query<{ seq: string | number }>(
      `insert into truth_changes (at, action, claims, undo, undoes) values ($1, $2, $3, $4::jsonb, $5)
       returning seq`,
      [w.at.toISOString(), w.action, touched, JSON.stringify(undo), w.undoes ?? null]
    );
    return Number(r.rows[0].seq);
  });
}

interface ChangeRow {
  seq: string | number;
  at: Date;
  action: string;
  claims: string[];
  undo: TruthUndo;
  undoes: string | number | null;
  undone_at: Date | null;
}

const toChange = (r: ChangeRow): TruthChange => ({
  seq: Number(r.seq),
  at: r.at.toISOString(),
  action: r.action,
  claims: r.claims as ClaimId[],
  undo: r.undo,
  undoes: r.undoes === null ? null : Number(r.undoes),
  undoneAt: r.undone_at?.toISOString() ?? null
});

/** One change by its seq, or null. */
export async function truthChange(db: Tx, seq: number): Promise<TruthChange | null> {
  const r = await db.query<ChangeRow>(`select * from truth_changes where seq = $1`, [seq]);
  return r.rows[0] ? toChange(r.rows[0]) : null;
}

/** The newest changes first. */
export async function truthChanges(db: Tx, limit = 50): Promise<TruthChange[]> {
  const r = await db.query<ChangeRow>(`select * from truth_changes order by seq desc limit $1`, [
    limit
  ]);
  return r.rows.map(toChange);
}

/** The newest change's seq, or 0: a rendering records it as the truth it was built on. */
export async function truthSeq(db: Tx): Promise<number> {
  const r = await db.query<{ seq: string | number }>(
    `select coalesce(max(seq), 0) as seq from truth_changes`
  );
  return Number(r.rows[0].seq);
}

/**
 * Adds ids to what a claim is about, keeping those it had: a writer that forms the same claim again
 * from new evidence widens its reach and never narrows it. Not a status or a link, so no change row.
 */
export async function widenAbout(db: Tx, id: string, ids: string[]): Promise<void> {
  if (!ids.length) return;
  await db.query(
    `update claims set about = about || array(select unnest($2::text[]) except select unnest(about))
     where id = $1`,
    [id, ids]
  );
}

/** What a claim rests on and how its writer finds it again, revised in place. */
export interface ClaimBasis {
  /** Its tellings: the logged events it rests on, oldest first. */
  evidence?: string[];
  receipts?: { source: string; detail: string }[];
  /** The writer's own keys (`Claim.keys`). */
  keys?: string[];
}

/**
 * Revises what a claim rests on in place: a line told again gains a telling, a deleted chat's
 * receipt names its day, a topic's keywords move. Never its words, status or links, so no change
 * row: Undo of what said it still takes the claim back whole.
 */
export async function reviseClaim(db: Tx, id: string, b: ClaimBasis): Promise<void> {
  await db.query(
    `update claims set evidence = coalesce($2::text[], evidence),
       receipts = coalesce($3::jsonb, receipts), keys = coalesce($4::text[], keys)
     where id = $1`,
    [id, b.evidence ?? null, b.receipts ? JSON.stringify(b.receipts) : null, b.keys ?? null]
  );
}

/**
 * A finding of Uuli's own said in its writer's newer words, in place: the same claim, id, status
 * and links, so what rests on it and any answer to it hold. Only for a claim Uuli formed, never the
 * user's words. Its vector is made again from the new words when next read (`near.ts`).
 */
export async function rewordClaim(db: Tx, id: string, text: string): Promise<void> {
  await db.query(
    `update claims set text = $2, embedding = null
     where id = $1 and source like 'uuli.%' and text is distinct from $2`,
    [id, text]
  );
}

/** Stores built text whole, replacing what that key held. */
export async function setRendering(db: Tx, r: Rendering): Promise<void> {
  await db.query(
    `insert into renderings (key, parts, built_seq, built_at) values ($1, $2::jsonb, $3, $4)
     on conflict (key) do update set parts = excluded.parts, built_seq = excluded.built_seq,
       built_at = excluded.built_at`,
    [r.key, JSON.stringify(r.parts), r.builtSeq, r.builtAt]
  );
}

interface RenderingRow {
  key: string;
  parts: RenderingPart[];
  built_seq: string | number;
  built_at: Date;
}

const toRendering = (r: RenderingRow): Rendering => ({
  key: r.key,
  parts: r.parts,
  builtSeq: Number(r.built_seq),
  builtAt: r.built_at.toISOString()
});

export async function rendering(db: Tx, key: string): Promise<Rendering | null> {
  const r = await db.query<RenderingRow>(`select * from renderings where key = $1`, [key]);
  return r.rows[0] ? toRendering(r.rows[0]) : null;
}

/** Every rendering, or those whose key starts with `prefix`. */
export async function renderings(db: Tx, prefix?: string): Promise<Rendering[]> {
  const r = await db.query<RenderingRow>(
    `select * from renderings where $1::text is null or starts_with(key, $1) order by key`,
    [prefix ?? null]
  );
  return r.rows.map(toRendering);
}

export async function deleteRenderings(db: Tx, keys: string[]): Promise<number> {
  if (!keys.length) return 0;
  const r = await db.query(`delete from renderings where key = any($1)`, [keys]);
  return r.affectedRows ?? 0;
}

/**
 * Deletes claims (a never-store rule or a code named them), with their links and the changes that
 * name them, in one transaction. Text resting on them goes stale by id. Returns how many went.
 */
export async function deleteClaims(db: Db, ids: string[]): Promise<number> {
  if (!ids.length) return 0;
  return db.transaction(async (tx) => {
    await tx.query(`delete from truth_changes where claims && $1`, [ids]);
    await tx.query("delete from passages where source='open-brain' and id=any($1)", [
      ids.map((id) => 'ob:' + id)
    ]);
    await tx.query('update open_brain_rows set base=null,pending=null where claim_id=any($1)', [
      ids
    ]);
    const r = await tx.query(`delete from claims where id = any($1)`, [ids]);
    return r.affectedRows ?? 0;
  });
}

/** What every claim says, for the sweeps that judge stored words again. */
export async function claimWords(
  db: Tx
): Promise<{ id: string; text: string; words: string | null; source: string }[]> {
  const r = await db.query<{ id: string; text: string; words: string | null; source: string }>(
    `select id, text, words, source from claims order by seq`
  );
  return r.rows;
}

/**
 * What Forget on one source kind takes from the truth layer, inside its transaction: claims read
 * from it, and Uuli's claims that rest on it alone. Never one the user said.
 */
export async function forgetClaims(tx: Tx, kind: string): Promise<number> {
  await tx.query(
    `delete from truth_changes where claims && array(
       select id from claims where source <> 'you' and (origin = $1 or (
         jsonb_array_length(receipts) > 0 and not exists (
           select 1 from jsonb_array_elements(receipts) r where r->>'source' <> $1))))`,
    [kind]
  );
  const r = await tx.query(
    `delete from claims where source <> 'you' and (origin = $1 or (
       jsonb_array_length(receipts) > 0 and not exists (
         select 1 from jsonb_array_elements(receipts) r where r->>'source' <> $1)))`,
    [kind]
  );
  return r.affectedRows ?? 0;
}
