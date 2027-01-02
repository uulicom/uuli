export { prepareBatch } from './prepare-batch.ts';
import { measure, monitored } from './diagnostics.ts';
export { observeDatabase } from './diagnostics.ts';
// Uuli's memory: Postgres with pgvector, Uuli's own beside the app or PGlite inside
// the core process (`engine.ts`). Everything is
// a node (an item a scanner found, an entity several items share, a bucket, or
// an observation the reveal made) and nodes connect through edges, so Uuli can
// walk from "tidewick" to the repo, the downloads and the domain that mention it.
import { onScale } from '@uuli/models/scale';
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { breathe } from './breathe.ts';
import type { Db, Tx } from './db.ts';
import { localZone, openDb, openTemporary, PGLITE_OPTIONS, type Engine } from './engine.ts';
import type {
  BucketSlug,
  Claim,
  ClaimLink,
  LinkKind,
  Rendering,
  TruthChange,
  EgressEntry,
  EgressFinish,
  EgressStart,
  Guardrail,
  MemoryEdge,
  MemoryNode,
  MemoryWriter,
  Note,
  Reveal,
  SourceKind,
  Thing,
  ThingKind,
  UuliEvent
} from '@uuli/contract';
import { dataDir } from '@uuli/platform';
import * as log from './events.ts';
import type {
  EventQuery,
  ForgotFromSource,
  LoggedEvent,
  PurgedRows,
  SnapshotRow,
  SourceSummary
} from './events.ts';
import * as ledger from './egress.ts';
import type { EgressTotal } from './egress.ts';
export { EGRESS_KEEP_DAYS } from './egress.ts';
import * as onHome from './notes.ts';
import * as pas from './passages.ts';
import type { PassageHit, PassageInput, PassageRow } from './passages.ts';
export type { PassageHit, PassageInput, PassageRow } from './passages.ts';
export { writePassages } from './passages.ts';
import type { HeldNote } from './notes.ts';
import * as truth from './claims.ts';
import type { ClaimInput, ClaimQuery, TruthWrite } from './claims.ts';
export type { ClaimInput, ClaimQuery, TruthWrite } from './claims.ts';
import * as ahead from './calendar.ts';
import type { CalendarAheadRow, CalendarRead } from './calendar.ts';
export { CALENDAR_READ, type CalendarAheadRow, type CalendarRead } from './calendar.ts';
import { applyOnce, ONCE } from './once.ts';
export { RESET_FLOORS } from './once.ts';
export { answersFromAudience, groupsInOrder, type StoredAnswers } from './rule-answers.ts';
export * from './moments.ts';
export { breathe } from './breathe.ts';
export type { Db, ExecOptions, Results, Tx } from './db.ts';
export { chosenEngine, postgresAvailable, type Engine } from './engine.ts';
import { SCHEMA, vec } from './schema.ts';
import { answersFromAudience, groupsInOrder } from './rule-answers.ts';

export type {
  EgressTotal,
  EventQuery,
  ForgotFromSource,
  HeldNote,
  LoggedEvent,
  SnapshotRow,
  SourceSummary
};

/**
 * Where Uuli keeps its data: the system's data folder (`~/Library/Application Support` on the
 * Mac). The app sets UULI_HOME; development uses a separate folder.
 */
export function uuliHome(): string {
  if (process.env.UULI_HOME) return process.env.UULI_HOME;
  // A test never uses a real data folder. Under `node --test` with a name filter, a file's
  // throwaway home can be put back before its test runs, and the fallback below then wrote into
  // the developer's own "Uuli (dev)" (9 Dec 2026). Fail instead.
  if (process.env.NODE_TEST_CONTEXT)
    throw new Error(
      "A test asked for Uuli's data folder with UULI_HOME unset: call useThrowawayHome first, and run whole test files, not --test-name-pattern"
    );
  return dataDir(process.env.UULI_APP === '1' ? 'Uuli' : 'Uuli (dev)');
}

/**
 * Makes Uuli's data folder if it is missing and leaves it open to this login alone (0700), so
 * another account on the Mac cannot list or read what Uuli keeps. The app's shell does the same.
 */
export function privateHome(home: string): void {
  mkdirSync(home, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') chmodSync(home, 0o700);
}

export interface NodeRow {
  id: string;
  type: MemoryNode['type'];
  source: SourceKind | null;
  kind: string | null;
  key: string | null;
  label: string;
  text: string;
  bucket: BucketSlug | null;
  weight: number;
  at: Date | null;
  facts: Record<string, unknown>;
  tokens: string[];
  fingerprint: string | null;
  hidden: boolean;
  category: string | null;
}

/** Just what recall needs to find a name or count messages with a contact. */
export type EntityName = Pick<NodeRow, 'id' | 'type' | 'weight' | 'label' | 'facts'>;

export interface NodeInput {
  id: string;
  type: MemoryNode['type'];
  source?: SourceKind | null;
  kind?: string | null;
  key?: string | null;
  label: string;
  text?: string;
  bucket?: BucketSlug | null;
  weight?: number;
  at?: string | null;
  facts?: Record<string, unknown>;
  tokens?: string[];
  fingerprint?: string | null;
  hidden?: boolean;
  category?: string | null;
  /** Leave out to keep the stored embedding (an unchanged item). */
  embedding?: number[] | null;
}

export interface SearchHit extends NodeRow {
  score: number;
}

/** One piece of the user's own writing, as stored ("Your voice"). */
export interface WritingRow {
  id: string;
  source: string;
  register: string;
  text: string;
  origin: string | null;
  words: number;
  /** When the user wrote it: the message's own time, the commit's, the file's last change. */
  at: string | null;
  /** Where it lives, so it can be cited and opened again. */
  app?: string | null;
  conversation?: string | null;
  conversation_name?: string | null;
  is_group?: boolean | null;
  from_me?: boolean;
  native_id?: string | null;
}

export interface WritingInput extends WritingRow {
  /** Null for pieces too short to search by meaning. */
  embedding?: number[] | null;
}

export interface WritingHit extends WritingRow {
  score: number;
}

const COLUMNS =
  'id, type, source, kind, key, label, text, bucket, weight, at, facts, tokens, fingerprint, hidden, category';

/**
 * Every open runs this: the session zone, the schema, then pending once steps. Both engines start
 * at UTC, so the zone is set to this computer's, since SQL reads a day (`::date`) in it.
 */
async function prepare(db: Db): Promise<void> {
  await db.query(`select set_config('TimeZone', $1, false)`, [localZone()]);
  await db.exec(SCHEMA);
  await applyOnce(db);
}

/**
 * Lowercase letters and digits joined by dashes: the `<slug>` of a thing's `e:<slug>` id.
 * Exported so code that must know which id the writer gives a name uses this one rule.
 */
export const slug = (s: string): string =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '');

const strings = (x: unknown): string[] =>
  Array.isArray(x) ? x.filter((v): v is string => typeof v === 'string') : [];

/** Whether a stored `facts.named` has the shape `Thing.named` gives it. */
function isNamedBy(v: unknown): v is NonNullable<Thing['named']> {
  if (typeof v !== 'object' || v === null || !('by' in v)) return false;
  return v.by === 'contacts' || v.by === 'message';
}

/** A thing as its entity node holds it: the thing's fields in `facts`. */
function nodeThing(n: NodeRow): Thing {
  const f = n.facts;
  return {
    id: n.id,
    // `thing` and the things projection are the writers of `facts.kind`, each from a ThingKind.
    kind: f.kind as ThingKind,
    name: n.label,
    aliases: strings(f.aliases),
    handles: strings(f.handles),
    ...(Array.isArray(f.keys) ? { keys: strings(f.keys) } : {}),
    ...(isNamedBy(f.named) ? { named: { by: f.named.by } } : {}),
    firstSeen: typeof f.firstSeen === 'string' ? f.firstSeen : '',
    lastSeen: typeof f.lastSeen === 'string' ? f.lastSeen : ''
  };
}

/** Escapes a word for a Postgres regular expression. */
const literal = (w: string): string => w.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');

/**
 * The database, made to give the server's thread back: every query, and every query
 * inside a transaction, first yields if the thread has been held for a slice (`breathe`), so a
 * long run of queries never stops the app from answering. Done once per database.
 */
function breathing(db: PGlite): PGlite {
  const marked = db as PGlite & { uuliBreathing?: boolean };
  if (marked.uuliBreathing) return db;
  marked.uuliBreathing = true;
  const query = db.query.bind(db);
  const exec = db.exec.bind(db);
  const transaction = db.transaction.bind(db);
  db.query = (async (...args: Parameters<PGlite['query']>) => {
    await breathe();
    return query(...args);
  }) as PGlite['query'];
  db.exec = (async (...args: Parameters<PGlite['exec']>) => {
    await breathe();
    return exec(...args);
  }) as PGlite['exec'];
  db.transaction = (async (fn: Parameters<PGlite['transaction']>[0]) => {
    await breathe();
    return transaction(async (tx) => {
      const txQuery = tx.query.bind(tx);
      tx.query = (async (...args: Parameters<typeof tx.query>) => {
        await breathe();
        return txQuery(...args);
      }) as typeof tx.query;
      return fn(tx);
    });
  }) as PGlite['transaction'];
  return db;
}

export class Memory {
  readonly db: Db;
  private constructor(db: Db) {
    // PGlite runs on the server's own thread and must hand it back; Uuli's own Postgres runs in
    // its own process, so its queries never hold the thread.
    this.db = db instanceof PGlite ? breathing(db) : db;
  }

  /** PGlite in `dir`, whatever the engine: for tests and tools that name a folder. */
  static async open(dir = join(uuliHome(), 'db')): Promise<Memory> {
    mkdirSync(dir, { recursive: true });
    const db = await PGlite.create(dir, PGLITE_OPTIONS);
    await prepare(db);
    return new Memory(db);
  }

  /** Memory in `home` on the engine this system uses (`engine.ts`), as the app opens it. */
  static async openHome(home = uuliHome()): Promise<Memory> {
    privateHome(home);
    const { db } = await openDb(home);
    await prepare(db);
    return new Memory(db);
  }

  /** Wrap a database that is already open and has the schema and the once steps. */
  static wrap(db: Db): Memory {
    return new Memory(db);
  }

  /** An empty database, for tests: PGlite in memory, or Postgres with UULI_TEST_DB=postgres. */
  static async temporary(): Promise<Memory> {
    const db = await openTemporary();
    await prepare(db);
    return new Memory(db);
  }

  async close(): Promise<void> {
    await this.db.close();
  }

  // Nodes and edges

  async upsertNodes(nodes: NodeInput[]): Promise<void> {
    if (nodes.length === 0) return;
    await this.db.transaction(async (tx) => {
      for (const n of nodes) {
        const params = [
          n.id,
          n.type,
          n.source ?? null,
          n.kind ?? null,
          n.key ?? null,
          n.label,
          n.text ?? '',
          n.bucket ?? null,
          n.weight ?? 0,
          n.at ?? null,
          JSON.stringify(n.facts ?? {}),
          n.tokens ?? [],
          n.fingerprint ?? null,
          n.hidden ?? false,
          n.category ?? null,
          n.embedding ? vec(n.embedding) : null
        ];
        const keepEmbedding = n.embedding === undefined;
        await tx.query(
          `insert into nodes (${COLUMNS}, embedding)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$13,$14,$15,$16::vector)
           on conflict (id) do update set
             type = excluded.type, source = excluded.source, kind = excluded.kind, key = excluded.key,
             label = excluded.label, text = excluded.text, bucket = excluded.bucket,
             weight = excluded.weight, at = excluded.at, facts = excluded.facts,
             tokens = excluded.tokens, fingerprint = excluded.fingerprint,
             hidden = excluded.hidden, category = excluded.category,
             embedding = ${keepEmbedding ? 'coalesce(excluded.embedding, nodes.embedding)' : 'excluded.embedding'},
             last_seen = now()`,
          params
        );
      }
    });
  }

  async upsertEdges(edges: MemoryEdge[]): Promise<void> {
    if (edges.length === 0) return;
    await this.db.transaction(async (tx) => {
      for (const e of edges) {
        await tx.query(
          `insert into edges (src, dst, kind, weight) values ($1,$2,$3,$4)
           on conflict (src, dst, kind) do update set weight = excluded.weight`,
          [e.from, e.to, e.kind, e.weight]
        );
      }
    });
  }

  /** Remove every edge of these kinds that starts at one of these nodes, before relinking. */
  async clearEdges(kinds: string[], fromType?: MemoryNode['type']): Promise<void> {
    await this.db.query(
      fromType
        ? `delete from edges where kind = any($1) and src in (select id from nodes where type = $2)`
        : `delete from edges where kind = any($1)`,
      fromType ? [kinds, fromType] : [kinds]
    );
  }

  async deleteNodes(ids: string[]): Promise<void> {
    if (ids.length) await this.db.query(`delete from nodes where id = any($1)`, [ids]);
  }

  async fingerprints(): Promise<Map<string, string>> {
    const r = await this.db.query<{ id: string; fingerprint: string }>(
      `select id, fingerprint from nodes where type = 'item' and fingerprint is not null`
    );
    return new Map(r.rows.map((x) => [x.id, x.fingerprint]));
  }

  async nodes(
    opts: { type?: MemoryNode['type']; includeHidden?: boolean } = {}
  ): Promise<NodeRow[]> {
    const where: string[] = [];
    const params: unknown[] = [];
    if (opts.type) {
      params.push(opts.type);
      where.push(`type = $${params.length}`);
    }
    if (!opts.includeHidden) where.push('not hidden');
    const r = await this.db.query<NodeRow>(
      `select ${COLUMNS} from nodes ${where.length ? 'where ' + where.join(' and ') : ''}
       order by weight desc`,
      params
    );
    return r.rows;
  }

  /**
   * Visible entities in weight order, without decoding every node's text and tokens. Page by
   * the indexed id so each read lets other callers through. Stable sort keeps id order on ties.
   */
  async entityNames(signal?: AbortSignal): Promise<EntityName[]> {
    const names: EntityName[] = [];
    const limit = 2048;
    for (;;) {
      signal?.throwIfAborted();
      const { rows } = await this.db.query<EntityName>(
        `select id, type, weight, label, facts from nodes
         where type = 'entity' and not hidden and ($1::text is null or id > $1)
         order by id limit $2`,
        [names.at(-1)?.id ?? null, limit]
      );
      names.push(...rows);
      if (rows.length < limit) break;
      await breathe();
    }
    signal?.throwIfAborted();
    return names.sort((a, b) => b.weight - a.weight);
  }

  async node(id: string): Promise<NodeRow | null> {
    const r = await this.db.query<NodeRow>(`select ${COLUMNS} from nodes where id = $1`, [id]);
    return r.rows[0] ?? null;
  }

  /**
   * Exact meaning search over everything not hidden, nearest first, ties to the lower id. Ordering
   * by the score, not the distance operator, keeps the planner off the HNSW index, whose answer
   * depends on insert order.
   */
  async search(
    embedding: number[],
    opts: { limit?: number; types?: MemoryNode['type'][]; bucket?: BucketSlug } = {}
  ): Promise<SearchHit[]> {
    const params: unknown[] = [vec(embedding), opts.limit ?? 12];
    const where = ['not hidden', 'embedding is not null'];
    if (opts.types?.length) {
      params.push(opts.types);
      where.push(`type = any($${params.length})`);
    }
    if (opts.bucket) {
      params.push(opts.bucket);
      where.push(`bucket = $${params.length}`);
    }
    const r = await this.db.query<SearchHit>(
      `select ${COLUMNS}, 1 - (embedding <=> $1::vector) as score from nodes
       where ${where.join(' and ')}
       order by score desc, id limit $2`,
      params
    );
    return r.rows.map((x) => ({ ...x, score: onScale(x.score) }));
  }

  /** Walk the graph from one node, up to `depth` steps, never through hidden nodes. */
  async neighbourhood(
    id: string,
    depth = 2,
    limit = 80
  ): Promise<{ nodes: NodeRow[]; edges: MemoryEdge[] }> {
    const r = await this.db.query<{ src: string; dst: string; kind: string; weight: number }>(
      `with recursive walk(id, d) as (
         select $1::text, 0
         union
         select case when e.src = w.id then e.dst else e.src end, w.d + 1
         from walk w join edges e on e.src = w.id or e.dst = w.id
         join nodes n on n.id = case when e.src = w.id then e.dst else e.src end
         where w.d < $2 and not n.hidden
       )
       select distinct e.src, e.dst, e.kind, e.weight from edges e
       where e.src in (select id from walk) and e.dst in (select id from walk)
       limit $3`,
      [id, depth, limit * 4]
    );
    const ids = new Set<string>([id]);
    for (const e of r.rows) {
      ids.add(e.src);
      ids.add(e.dst);
    }
    const nodes = await this.db.query<NodeRow>(
      `select ${COLUMNS} from nodes where id = any($1) and not hidden order by weight desc limit $2`,
      [[...ids], limit]
    );
    const keep = new Set(nodes.rows.map((n) => n.id));
    return {
      nodes: nodes.rows,
      edges: r.rows
        .filter((e) => keep.has(e.src) && keep.has(e.dst))
        .map((e) => ({ from: e.src, to: e.dst, kind: e.kind, weight: e.weight }))
    };
  }

  /**
   * The whole map, trimmed to the strongest nodes, for the memory view; people are left out.
   * `perBucket` counts every drawable thing per bucket over all of memory, not just the trim, and
   * `kept` is their sum, so the Memory page's numbers agree. A node with no bucket counts in none.
   */
  async graph(limit = 400): Promise<{
    nodes: MemoryNode[];
    edges: MemoryEdge[];
    kept: number;
    perBucket: Partial<Record<BucketSlug, number>>;
  }> {
    const drawable = `not hidden and not (type = 'entity' and coalesce(facts->>'kind', '') = 'person')`;
    const n = await this.db.query<NodeRow>(
      `(select ${COLUMNS} from nodes where type in ('bucket','entity','observation','topic') and ${drawable})
       union all
       (select ${COLUMNS} from nodes where type = 'item' and not hidden order by weight desc limit $1)`,
      [limit]
    );
    const ids = n.rows.map((x) => x.id);
    const e = await this.db.query<{ src: string; dst: string; kind: string; weight: number }>(
      `select src, dst, kind, weight from edges where src = any($1) and dst = any($1)`,
      [ids]
    );
    const counted = await this.db.query<{ bucket: BucketSlug; n: number }>(
      `select bucket, count(*)::int as n from nodes
        where type in ('item','entity','observation','topic') and bucket is not null and ${drawable}
        group by bucket`
    );
    return {
      kept: counted.rows.reduce((sum, r) => sum + r.n, 0),
      perBucket: Object.fromEntries(counted.rows.map((r) => [r.bucket, r.n])),
      nodes: n.rows.map((x) => ({
        id: x.id,
        type: x.type,
        label: x.label,
        bucket: x.bucket ?? undefined,
        source: x.source ?? undefined,
        weight: x.weight,
        hidden: x.hidden
      })),
      edges: e.rows.map((x) => ({ from: x.src, to: x.dst, kind: x.kind, weight: x.weight }))
    };
  }

  /**
   * Nodes not hidden whose label or text holds any of these words as a whole word, case aside.
   * The score is how many of the words a node holds; ties go to the heavier node.
   */
  async wordNodes(words: string[], limit: number, signal?: AbortSignal): Promise<SearchHit[]> {
    if (words.length === 0) return [];
    const patterns = words.map((w) => `\\m${literal(w)}\\M`);
    // Native Postgres scores in its own process. PGlite scores on this thread, so split its
    // scan at indexed id boundaries. Each range can contribute at most the requested limit.
    const hits: SearchHit[] = [];
    let after: string | null = null;
    for (;;) {
      signal?.throwIfAborted();
      const through: string | null =
        this.db instanceof PGlite
          ? ((
              await this.db.query<{ id: string }>(
                `select id from nodes where ($1::text is null or id > $1)
             order by id offset 4095 limit 1`,
                [after]
              )
            ).rows[0]?.id ?? null)
          : null;
      signal?.throwIfAborted();
      const r = await this.db.query<SearchHit>(
        `select ${COLUMNS}, s.score from nodes n
         cross join lateral (
           select count(*)::int as score from unnest($1::text[]) w
           where n.label ~* w or (n.text <> '' and n.text ~* w)) s
         where not n.hidden and s.score > 0
           and ($3::text is null or n.id > $3) and ($4::text is null or n.id <= $4)
         order by s.score desc, n.weight desc, n.id limit $2`,
        [patterns, limit, after, through]
      );
      if (after === null && through === null) return r.rows;
      hits.push(...r.rows);
      // Stable sort keeps the database's id order for equally scored, equally heavy hits.
      hits.sort((a, b) => b.score - a.score || b.weight - a.weight);
      if (hits.length > limit) hits.length = limit;
      if (through === null) return hits;
      after = through;
      await breathe();
    }
  }

  /** Sets what the rules decide for each node, as they are now. */
  async setHidden(rows: { id: string; hidden: boolean; category: string | null }[]): Promise<void> {
    if (rows.length === 0) return;
    await this.db.transaction(async (tx) => {
      for (const r of rows) {
        await tx.query(`update nodes set hidden = $2, category = $3 where id = $1`, [
          r.id,
          r.hidden,
          r.category
        ]);
      }
    });
  }

  // Things: entity nodes, written by a processor through its MemoryWriter.

  /**
   * The only way a processor changes memory. `by` is the processor's id: its things carry it in
   * `facts.by`, so a replay can delete exactly them, whatever the input says, so no processor
   * writes in another's name.
   */
  writer(by: string): MemoryWriter {
    return {
      // A raw handle never starts with `phone:` or `email:`, so it never matches a linking key.
      thingByHandle: async (handle) => {
        const r = await this.db.query<NodeRow>(
          `select ${COLUMNS} from nodes
           where type = 'entity' and (facts->'handles' ? $1 or facts->'keys' ? $1)
           order by id limit 1`,
          [handle]
        );
        return r.rows[0] ? nodeThing(r.rows[0]) : null;
      },
      thingById: async (id) => {
        const r = await this.db.query<NodeRow>(
          `select ${COLUMNS} from nodes where type = 'entity' and id = $1`,
          [id]
        );
        return r.rows[0] ? nodeThing(r.rows[0]) : null;
      },
      thingsByKey: async (key) => {
        const r = await this.db.query<NodeRow>(
          `select ${COLUMNS} from nodes where type = 'entity' and facts->'keys' ? $1 order by id`,
          [key]
        );
        return r.rows.map(nodeThing);
      },
      thing: async (input) => {
        const id = input.id ?? `e:${slug(input.name) || slug(input.handles[0] ?? '')}`;
        if (id === 'e:')
          throw new Error('A thing needs a name or a handle with a letter or digit.');
        const { kind, aliases, handles, keys, named, firstSeen, lastSeen } = input;
        await this.upsertNodes([
          {
            id,
            type: 'entity',
            label: input.name,
            at: lastSeen,
            facts: {
              kind,
              aliases,
              handles,
              ...(keys ? { keys } : {}),
              ...(named ? { named } : {}),
              firstSeen,
              lastSeen,
              by
            }
          }
        ]);
        return id;
      },
      // Edges go with the node (`on delete cascade`).
      dropThing: async (id) => {
        await this.db.query(
          `delete from nodes where id = $1 and type = 'entity' and facts->>'by' = $2`,
          [id, by]
        );
      }
    };
  }

  /** Deletes the things one processor wrote, before it replays the log. Returns how many. */
  async deleteThingsBy(by: string): Promise<number> {
    const r = await this.db.query(`delete from nodes where type = 'entity' and facts->>'by' = $1`, [
      by
    ]);
    return r.affectedRows ?? 0;
  }

  // The log (events.ts)

  appendEvents(events: UuliEvent[], onScanError?: log.ScanError): Promise<number> {
    return log.appendEvents(this.db, events, onScanError);
  }

  loggedIds(ids: string[]): Promise<Set<string>> {
    return log.loggedIds(this.db, ids);
  }

  stripText(kinds: string[], uptoSeq: number): Promise<number> {
    return log.stripText(this.db, kinds, uptoSeq);
  }

  /** Takes the text out of the named events (a one-time code kept before the door knew codes). */
  stripTextOf(ids: string[]): Promise<number> {
    return log.stripTextOf(this.db, ids);
  }

  pruneEvents(kind: string, uptoSeq: number): Promise<number> {
    return log.pruneEvents(this.db, kind, uptoSeq);
  }

  /** Deletes named log events, moments and app history together: the never-store purge. */
  purgeRows(rows: PurgedRows): Promise<{ events: number; moments: number; appHistory: number }> {
    return log.purgeRows(this.db, rows);
  }

  deleteEvents(ids: string[]): Promise<number> {
    return log.deleteEvents(this.db, ids);
  }

  events(q: EventQuery = {}): Promise<LoggedEvent[]> {
    return log.events(this.db, q);
  }

  /** Read as far as needed, in log order. A new append never extends a read in progress. */
  async *eventPages(q: Omit<EventQuery, 'limit'>): AsyncGenerator<LoggedEvent[]> {
    const throughSeq = q.throughSeq ?? (await this.headSeq());
    const limit = 512;
    let afterSeq = q.afterSeq ?? 0;
    while (afterSeq < throughSeq) {
      const page = await this.events({ ...q, afterSeq, throughSeq, limit });
      if (!page.length) return;
      afterSeq = page[page.length - 1].seq;
      yield page;
      if (page.length < limit) return;
      await breathe();
    }
  }

  headSeq(): Promise<number> {
    return log.headSeq(this.db);
  }

  snapshot(sources: string[]): Promise<SnapshotRow[]> {
    return log.snapshot(this.db, sources);
  }

  sourceSummary(writingKinds: Readonly<Record<string, SourceKind>>): Promise<SourceSummary[]> {
    return log.sourceSummary(this.db, writingKinds);
  }

  forgetSource(kind: SourceKind, writingSources: string[]): Promise<ForgotFromSource> {
    return log.forgetSource(this.db, kind, writingSources);
  }

  // The truth layer (claims.ts, calendar.ts). Status and links change only through `writeTruth`,
  // which the core's truth/apply.ts alone calls.

  claims(q?: ClaimQuery): Promise<Claim[]> {
    return truth.claims(this.db, q);
  }

  claimLinks(q?: { ids?: string[]; kinds?: LinkKind[] }): Promise<ClaimLink[]> {
    return truth.claimLinks(this.db, q);
  }

  writeTruth(w: TruthWrite): Promise<number> {
    return truth.writeTruth(this.db, w);
  }

  truthChange(seq: number): Promise<TruthChange | null> {
    return truth.truthChange(this.db, seq);
  }

  truthChanges(limit?: number): Promise<TruthChange[]> {
    return truth.truthChanges(this.db, limit);
  }

  truthSeq(): Promise<number> {
    return truth.truthSeq(this.db);
  }

  setRendering(r: Rendering): Promise<void> {
    return truth.setRendering(this.db, r);
  }

  rendering(key: string): Promise<Rendering | null> {
    return truth.rendering(this.db, key);
  }

  renderings(prefix?: string): Promise<Rendering[]> {
    return truth.renderings(this.db, prefix);
  }

  deleteRenderings(keys: string[]): Promise<number> {
    return truth.deleteRenderings(this.db, keys);
  }

  deleteClaims(ids: string[]): Promise<number> {
    return truth.deleteClaims(this.db, ids);
  }

  widenAbout(id: string, ids: string[]): Promise<void> {
    return truth.widenAbout(this.db, id, ids);
  }

  reviseClaim(id: string, basis: truth.ClaimBasis, tx?: Tx): Promise<void> {
    return truth.reviseClaim(tx ?? this.db, id, basis);
  }

  rewordClaim(id: string, text: string): Promise<void> {
    return truth.rewordClaim(this.db, id, text);
  }

  claimWords(): Promise<{ id: string; text: string; words: string | null; source: string }[]> {
    return truth.claimWords(this.db);
  }

  replaceCalendarAhead(read: CalendarRead & { rows: CalendarAheadRow[] }): Promise<void> {
    return ahead.replaceCalendarAhead(this.db, read);
  }

  calendarAhead(
    q: { from: Date; to: Date } | { ids: string[] } | { series: string[] } | { nodes: string[] }
  ): Promise<CalendarAheadRow[]> {
    return ahead.calendarAhead(this.db, q);
  }

  calendarRead(): Promise<CalendarRead | null> {
    return ahead.calendarRead(this.db);
  }

  deleteCalendarAhead(ids: string[]): Promise<number> {
    return ahead.deleteCalendarAhead(this.db, ids);
  }

  /** The scan's Memory nodes for these occurrences (`calendar_ahead` ids), deleted. */
  forgetScanCopies(ids: string[]): Promise<number> {
    return ahead.forgetScanCopies(this.db, ids);
  }

  /** The scan's title passage for an occurrence Uuli changed: moved with it, or deleted. */
  settleScanTitle(
    before: { title: string; at: string },
    after: { title: string; at: string } | null
  ): Promise<number> {
    return ahead.settleScanTitle(this.db, before, after);
  }

  // The ledger (egress.ts)

  startEgress(row: EgressStart): Promise<string> {
    return ledger.startEgress(this.db, row);
  }

  finishEgress(id: string, done: EgressFinish): Promise<void> {
    return ledger.finishEgress(this.db, id, done);
  }

  finishOpenEgress(): Promise<void> {
    return ledger.finishOpenEgress(this.db);
  }

  egress(q: { before?: string; limit: number }): Promise<EgressEntry[]> {
    return ledger.egress(this.db, q);
  }

  egressSummary(since: string): Promise<EgressTotal[]> {
    return ledger.egressSummary(this.db, since);
  }

  // Notes abilities put on Home (notes.ts)

  setNotes(ability: string, notes: Note[]): Promise<void> {
    return onHome.setNotes(this.db, ability, notes);
  }

  notes(now: Date): Promise<HeldNote[]> {
    return onHome.notes(this.db, now);
  }

  async counts(): Promise<{ items: number; hidden: number; entities: number; edges: number }> {
    const r = await this.db.query<{
      items: number;
      hidden: number;
      entities: number;
      edges: number;
    }>(
      `select
         (select count(*)::int from nodes where type = 'item') as items,
         (select count(*)::int from nodes where hidden) as hidden,
         (select count(*)::int from nodes where type = 'entity') as entities,
         (select count(*)::int from edges) as edges`
    );
    return r.rows[0];
  }

  // The full text: passages Uuli read with the user's yes, guarded before they land.

  upsertPassages(rows: PassageInput[]): Promise<void> {
    return pas.upsertPassages(this.db, rows);
  }

  prunePassages(items: string[], keep: string[]): Promise<number> {
    return pas.prunePassages(this.db, items, keep);
  }

  deletePassages(by: {
    items?: string[];
    source?: string;
    kinds?: string[];
    prefix?: string;
    ids?: string[];
  }): Promise<number> {
    return pas.deletePassages(this.db, by);
  }

  passageItems(source: string, kinds: string[]): Promise<string[]> {
    return pas.passageItems(this.db, source, kinds);
  }

  searchPassages(
    embedding: number[],
    opts: { limit?: number; min?: number; kinds?: string[] } = {}
  ): Promise<PassageHit[]> {
    return pas.searchPassages(this.db, embedding, opts);
  }

  matchPassages(
    query: string,
    opts: { limit?: number; kinds?: string[] } = {}
  ): Promise<PassageHit[]> {
    return pas.matchPassages(this.db, query, opts);
  }

  itemPassages(item: string): Promise<PassageRow[]> {
    return pas.itemPassages(this.db, item);
  }

  passage(id: string): Promise<PassageRow | null> {
    return pas.passage(this.db, id);
  }

  unembeddedPassages(limit: number): Promise<{ id: string; title: string | null; text: string }[]> {
    return pas.unembeddedPassages(this.db, limit);
  }

  setPassageVectors(rows: { id: string; embedding: number[] }[]): Promise<void> {
    return pas.setPassageVectors(this.db, rows);
  }

  passageCounts(): Promise<{ source: string; kind: string; n: number; embedded: number }[]> {
    return pas.passageCounts(this.db);
  }

  recentPassages(opts: {
    kinds?: string[];
    fromMe?: boolean;
    who?: string;
    limit?: number;
    items?: string[];
  }): Promise<PassageRow[]> {
    return pas.recentPassages(this.db, opts);
  }

  // Your voice: the user's own writing, kept on this Mac.

  async upsertWriting(rows: WritingInput[]): Promise<void> {
    if (rows.length === 0) return;
    await this.db.transaction(async (tx) => {
      for (const r of rows) {
        await tx.query(
          `insert into writing (id, source, register, text, origin, words, at, embedding,
             app, conversation, conversation_name, is_group, from_me, native_id)
           values ($1, $2, $3, $4, $5, $6, $7, $8::vector, $9, $10, $11, $12, $13, $14)
           on conflict (id) do update set source = excluded.source, register = excluded.register,
             text = excluded.text, origin = excluded.origin, words = excluded.words, at = excluded.at,
             embedding = excluded.embedding, app = excluded.app,
             conversation = excluded.conversation, conversation_name = excluded.conversation_name,
             is_group = excluded.is_group, from_me = excluded.from_me, native_id = excluded.native_id`,
          [
            r.id,
            r.source,
            r.register,
            r.text,
            r.origin,
            r.words,
            r.at,
            r.embedding ? vec(r.embedding) : null,
            r.app ?? null,
            r.conversation ?? null,
            r.conversation_name ?? null,
            r.is_group ?? null,
            r.from_me ?? true,
            r.native_id ?? null
          ]
        );
      }
    });
  }

  /** Removes pieces by id, or every piece whose id starts with `prefix`. */
  async deleteWriting(ids: string[], prefix?: string): Promise<void> {
    if (ids.length) await this.db.query(`delete from writing where id = any($1)`, [ids]);
    if (prefix) await this.db.query(`delete from writing where starts_with(id, $1)`, [prefix]);
  }

  async clearWriting(): Promise<void> {
    await this.db.query(`delete from writing`);
  }

  /** Keeps the newest `keep` pieces of a source and removes the rest. */
  async pruneWriting(source: string, keep: number): Promise<number> {
    const r = await this.db.query<{ n: number }>(
      `with gone as (
         delete from writing where source = $1 and id not in (
           select id from writing where source = $1 order by at desc nulls last limit $2)
         returning 1)
       select count(*)::int as n from gone`,
      [source, keep]
    );
    return r.rows[0]?.n ?? 0;
  }

  /** How many pieces, by register and source. */
  async writingCounts(): Promise<{ register: string; source: string; n: number }[]> {
    const r = await this.db.query<{ register: string; source: string; n: number }>(
      `select register, source, count(*)::int as n from writing group by register, source
       order by register, source`
    );
    return r.rows;
  }

  /** Pieces without their vectors: one register's, or all, newest first. */
  async writingPieces(opts: { register?: string; limit?: number } = {}): Promise<WritingRow[]> {
    const r = await this.db.query<WritingRow>(
      `select id, source, register, text, origin, words, at, app, conversation, conversation_name, is_group, from_me, native_id
       from writing
       where ($1::text is null or register = $1) order by at desc nulls last limit $2`,
      [opts.register ?? null, opts.limit ?? 5_000]
    );
    return r.rows;
  }

  /** The user's own pieces closest in meaning to `embedding`, optionally of one register. */
  /**
   * The user's own pieces nearest `embedding`, of one register and in some conversations when
   * asked (a reader's own threads, so a draft to them sounds like what they write to them).
   */
  async searchWriting(
    embedding: number[],
    opts: { register?: string; limit?: number; minWords?: number; conversations?: string[] } = {}
  ): Promise<WritingHit[]> {
    const r = await this.db.query<WritingHit>(
      `select id, source, register, text, origin, words, at, app, conversation, conversation_name, is_group, from_me, native_id,
              1 - (embedding <=> $1::vector) as score
       from writing
       where embedding is not null and words >= $2 and ($3::text is null or register = $3)
         and ($5::text[] is null or conversation = any($5::text[]))
       order by embedding <=> $1::vector limit $4`,
      [
        vec(embedding),
        opts.minWords ?? 0,
        opts.register ?? null,
        opts.limit ?? 8,
        opts.conversations ?? null
      ]
    );
    return r.rows.map((x) => ({ ...x, score: onScale(x.score) }));
  }

  async writingIds(source?: string): Promise<Set<string>> {
    const r = await this.db.query<{ id: string }>(
      `select id from writing where ($1::text is null or source = $1)`,
      [source ?? null]
    );
    return new Set(r.rows.map((x) => x.id));
  }

  // Guardrails

  async guardrails(): Promise<Guardrail[]> {
    const r = await this.db.query<{
      id: string;
      kind: Guardrail['kind'];
      phrase: string;
      category: Guardrail['category'] | null;
      builtin: boolean;
      enabled: boolean;
      audience: string[] | null;
      people: string[] | null;
      exceptions: string[] | null;
      stand_in: string | null;
      groups: string[] | null;
      may_say: string[] | null;
    }>(
      `select id, kind, phrase, category, builtin, enabled, audience, people, exceptions,
         stand_in, groups, may_say
         from guardrails order by builtin desc, created_at`
    );
    // A rule of the user's own is a topic and who it is kept from (docs/decisions/2026-12-09_rules-are-topics-your-ai-applies.md): its groups as stored, else
    // read from the old `audience` list. A rule that named no one and no group keeps it from anyone
    // the user writes to. Absent fields are the rule's defaults, as the contract reads them.
    return r.rows.map(
      ({ audience, people, exceptions, stand_in, groups, may_say, category, ...g }) => {
        const kept = g.builtin
          ? null
          : groups?.length
            ? groupsInOrder(groups)
            : people?.length
              ? []
              : answersFromAudience(g.kind, audience).groups;
        return {
          ...g,
          ...(category ? { category } : {}),
          ...(kept ? { groups: kept } : {}),
          ...(people?.length ? { people } : {}),
          ...(exceptions?.length ? { except: exceptions } : {}),
          ...(stand_in ? { standIn: stand_in } : {}),
          ...(may_say?.length ? { maySay: may_say } : {})
        };
      }
    );
  }

  /**
   * Saves a rule. `people`, `except`, `standIn`, `groups` and `maySay` are each kept when
   * absent, so a switch that sends only the rule's id and `enabled` never clears them; an empty
   * `maySay` clears it.
   */
  async saveGuardrail(g: Guardrail, embedding?: number[] | null): Promise<void> {
    await this.db.query(
      `insert into guardrails (id, kind, phrase, category, builtin, enabled, embedding,
         people, stand_in, exceptions, groups, may_say)
       values ($1,$2,$3,$4,$5,$6,$7::vector,$8::text[],$9,$10::text[],$11::text[],$12::text[])
       on conflict (id) do update set kind = excluded.kind, phrase = excluded.phrase,
         category = excluded.category, enabled = excluded.enabled,
         embedding = coalesce(excluded.embedding, guardrails.embedding),
         people = coalesce($8::text[], guardrails.people),
         stand_in = coalesce($9, guardrails.stand_in),
         exceptions = coalesce($10::text[], guardrails.exceptions),
         groups = coalesce($11::text[], guardrails.groups),
         may_say = coalesce($12::text[], guardrails.may_say)`,
      [
        g.id,
        g.kind,
        g.phrase,
        g.category ?? null,
        g.builtin,
        g.enabled,
        embedding ? vec(embedding) : null,
        g.people ?? null,
        g.standIn ?? null,
        g.except ?? null,
        g.groups ? groupsInOrder(g.groups) : null,
        g.maySay ?? null
      ]
    );
  }

  async deleteGuardrail(id: string): Promise<void> {
    await this.db.query(`delete from guardrails where id = $1 and not builtin`, [id]);
  }

  /** Apply a never-store rule to what is already stored: matching items are deleted. */
  async forget(ids: string[]): Promise<number> {
    if (!ids.length) return 0;
    const r = await this.db.query(`delete from nodes where id = any($1)`, [ids]);
    return r.affectedRows ?? 0;
  }

  // Runs and reveals

  async startRun(id: string, choice: unknown): Promise<void> {
    await this.db.query(
      `insert into runs (id, started_at, status, choice) values ($1, now(), 'running', $2::jsonb)`,
      [id, JSON.stringify(choice)]
    );
  }

  async finishRun(id: string, status: 'done' | 'failed', stats: unknown): Promise<void> {
    await this.db.query(
      `update runs set finished_at = now(), status = $2, stats = $3::jsonb where id = $1`,
      [id, status, JSON.stringify(stats)]
    );
  }

  // The final script replaces the early one without undoing playback progress or a skip.
  async saveReveal(id: string, runId: string, reveal: Reveal, onboarding = false): Promise<void> {
    await this.db.query(
      `insert into reveals (id, run_id, payload, onboarding_beat) values ($1,$2,$3::jsonb,$4)
       on conflict (id) do update set payload = excluded.payload`,
      [id, runId, JSON.stringify(reveal), onboarding ? '' : null]
    );
  }

  async latestRevealRow() {
    const r = await this.db.query<{
      payload: Reveal;
      run_id: string | null;
      onboarding_beat: string | null;
    }>(`select payload, run_id, onboarding_beat from reveals order by created_at desc limit 1`);
    return r.rows[0] ?? null;
  }

  async latestReveal(): Promise<Reveal | null> {
    return (await this.latestRevealRow())?.payload ?? null;
  }

  // A delayed write can neither reopen a completed reveal nor move a different run.
  async setRevealBeat(run: string, beat: string | null): Promise<void> {
    await this.db.query(
      `update reveals set onboarding_beat = $2 where run_id = $1 and onboarding_beat is not null`,
      [run, beat]
    );
  }

  async getSetting<T>(key: string): Promise<T | null> {
    const r = await this.db.query<{ value: T }>(`select value from settings where key = $1`, [key]);
    return r.rows[0]?.value ?? null;
  }

  async setSetting(key: string, value: unknown): Promise<void> {
    await this.db.query(
      `insert into settings (key, value) values ($1, $2::jsonb)
       on conflict (key) do update set value = excluded.value`,
      [key, JSON.stringify(value)]
    );
  }

  /**
   * Writes only the given fields of an object setting; the stored fields not given stay as they
   * are. With a `change`, one more field changes as it is stored at that moment (`SettingChange`).
   * One statement, so a caller that read the setting earlier cannot save a field someone else
   * changed since back over it, and two changes at once both stay.
   */
  async mergeSetting(
    key: string,
    fields: Record<string, unknown>,
    change?: SettingChange
  ): Promise<void> {
    const { patch, params } = change
      ? changeSql(change)
      : { patch: () => `'{}'::jsonb`, params: [] };
    await this.db.query(
      `insert into settings (key, value) values ($1, $2::jsonb || ${patch(`'{}'::jsonb`)})
       on conflict (key) do update set value = settings.value || $2::jsonb || ${patch('settings.value')}`,
      [key, JSON.stringify(fields), ...params]
    );
  }

  /**
   * Sets one field of an object setting to the later of its stored time and `at` (ISO 8601). A
   * field that holds no time, or null, takes `at`. One statement, so writers of the same setting
   * at once each keep their own field, and a writer with an earlier time never moves one back.
   */
  async keepLaterTime(key: string, field: string, at: string): Promise<void> {
    await this.db.query(
      `insert into settings (key, value) values ($1, jsonb_build_object($2::text, $3::text))
       on conflict (key) do update set value = settings.value || jsonb_build_object(
         $2::text,
         case when (settings.value ->> $2::text)::timestamptz >= $3::timestamptz
              then settings.value -> $2::text
              else to_jsonb($3::text) end)`,
      [key, field, at]
    );
  }

  /**
   * Forget everything Uuli gathered: items, entities, buckets, observations,
   * connections, reveals, runs, the log, every truth table, abilities' notes, and what was
   * learned from them. Keeps what the user chose: their guardrails, their access
   * choices, and the MCP token, so a connected AI keeps working. Keeps the ledger of
   * what left the Mac, because what was sent cannot be unsent. Keeps `once` too, so a one-time step
   * never runs again; the sources' and processors' cursors and `forgotten-at` go
   * with the rest. Returns how many nodes were removed.
   */
  async resetGathered(options: { personal?: boolean } = {}): Promise<number> {
    const r = await this.db.query<{ n: number }>(`select count(*)::int as n from nodes`);
    await this.db.transaction(async (tx) => {
      await tx.query(`delete from edges`);
      await tx.query(`delete from nodes`);
      await tx.query(`delete from reveals`);
      await tx.query(`delete from runs`);
      await tx.query(`delete from moments`);
      await tx.query(`delete from app_history`);
      await tx.query(`delete from keepers`);
      await tx.query(`delete from writing`);
      await tx.query(`delete from open_brain_rows`);
      await tx.query(`delete from passages`);
      await tx.query(`delete from events`);
      // The truth layer: claims (their links go with them), built text, changes, the calendar.
      await tx.query(`delete from truth_changes`);
      await tx.query(`delete from claims`);
      await tx.query(`delete from renderings`);
      await tx.query(`delete from calendar_ahead`);
      await tx.query(`delete from notes`);
      // What Uuli inferred goes; what the user answered about what matters to them stays.
      await tx.query(`delete from cares where status = 'inferred'`);
      await tx.query(`delete from ready`);
      // A reset runs Get started again, questions included, so the answers and what they formed
      // go too.
      await tx.query(`delete from answers`);
      await tx.query(`delete from cares where by = 'questions'`);
      // A confirmed personal reset also removes chats and choices, stopping collection.
      // Keep exclusions, the disclosure ledger, migration markers and text age limits.
      if (options.personal) {
        await tx.query('delete from mcp_connections');
        await tx.query('delete from phone_alerts');
        await tx.query('delete from unfinished');
        await tx.query('delete from approval_history');
        await tx.query('delete from workflows');
        await tx.query('delete from agents');
        await tx.query('delete from chats');
        await tx.query('delete from chat_folders');
        await tx.query('delete from lessons');
        await tx.query('delete from cares');
        await tx.query(
          `delete from settings where key not in ('once','text-retention','item-privacy','clear-connections')`
        );
        return;
      }
      // Kept: choices the user made and what they told Uuli (access, the MCP token, who their
      // people are, the watcher's switches, the voice, the writing switch and their corrections,
      // whether Uuli learns from chats, the price update switch, the embedding model), not what Uuli
      // gathered. A token not yet moved to the Keychain is kept so a reset never cuts off a connected
      // AI; once moved, its key matches nothing. The model stays: stored vectors are its, and a server started without it
      // reads questions with the other model.
      await tx.query(
        `delete from settings where key not in ('access', 'mcp-token', 'people', 'watch', 'voice', 'writing-choice', 'learn-chats', 'price-updates', 'once', 'embedder', 'text-retention', 'clear-connections')`
      );
    });
    return r.rows[0].n;
  }
}

/**
 * One field of an object setting that `mergeSetting` changes from its stored value, in the same
 * statement: `append` adds items to the end of a list and keeps its last `keep`; `removeId` takes
 * the items with that `id` out of each listed list; `set` writes keys of an object field, and a
 * key set to null is removed.
 */
export type SettingChange =
  | { field: string; append: unknown[]; keep: number }
  | { fields: string[]; removeId: string }
  | { field: string; set: Record<string, unknown> };

/**
 * The change as a jsonb object of the fields it writes, over `cur` (the stored value, or an empty
 * object when there is none), with its parameters from `$3`.
 */
function changeSql(change: SettingChange): {
  patch: (cur: string) => string;
  params: unknown[];
} {
  if ('append' in change) {
    // The stored list and the new items, as one list, numbered from 1 so the last `keep` stay.
    const list = (cur: string) => `coalesce(${cur} -> $3::text, '[]'::jsonb) || $4::jsonb`;
    return {
      patch: (cur) => `jsonb_build_object($3::text,
        (select coalesce(jsonb_agg(e order by i), '[]'::jsonb)
           from jsonb_array_elements(${list(cur)}) with ordinality as t(e, i)
          where i > jsonb_array_length(${list(cur)}) - $5::int))`,
      params: [change.field, JSON.stringify(change.append.slice(-change.keep)), change.keep]
    };
  }
  if ('removeId' in change)
    return {
      patch: (cur) => `(select coalesce(jsonb_object_agg(f,
          (select coalesce(jsonb_agg(e order by i), '[]'::jsonb)
             from jsonb_array_elements(coalesce(${cur} -> f, '[]'::jsonb)) with ordinality as t(e, i)
            where e ->> 'id' is distinct from $4::text)), '{}'::jsonb)
        from unnest($3::text[]) as f)`,
      params: [change.fields, change.removeId]
    };
  const entries = Object.entries(change.set);
  return {
    // Every key given goes first, then the ones with a value come back with it.
    patch: (cur) =>
      `jsonb_build_object($3::text, (coalesce(${cur} -> $3::text, '{}'::jsonb) - $4::text[]) || $5::jsonb)`,
    params: [
      change.field,
      entries.map(([k]) => k),
      JSON.stringify(Object.fromEntries(entries.filter(([, v]) => v !== null)))
    ]
  };
}

/**
 * The one database per process lives on globalThis, so a development reload never opens a second
 * PGlite on the same files. The Memory wrapper is made fresh from the current class each call, so
 * a reload's new methods exist; the schema and new once steps run again on reload too.
 */
type Holder = { db?: Promise<Db>; prepared?: string; engine?: Engine };
/** What `prepare` applied: a reload with a new statement or a new once step prepares again. */
const PREPARED = SCHEMA + ONCE.map((s) => s.name).join(',');
const g = globalThis as unknown as {
  uuliMemoryDb?: Holder;
  /** The older holder, which kept the whole Memory instance. */
  uuliMemory?: { memory?: Promise<{ db: Db }> };
};

/** The engine this process's memory runs on, once it has opened. */
export function memoryEngine(): Engine | undefined {
  return g.uuliMemoryDb?.engine;
}

// During shutdown, wait for an existing open without starting another one.
export async function closeMemoryIfOpen(): Promise<void> {
  const db = await g.uuliMemoryDb?.db;
  await db?.close();
}

export async function memory(): Promise<Memory> {
  g.uuliMemoryDb ??= {};
  const holder = g.uuliMemoryDb;
  // A dev server started on the older code already has the files open: reuse that
  // connection. Two PGlite instances on one folder would corrupt it.
  const earlier = g.uuliMemory?.memory;
  if (!holder.db && earlier) holder.db = earlier.then((m) => m.db);
  holder.db ??= measure('connect', () => openDb(uuliHome())).then(({ db, engine }) => {
    holder.engine = engine;
    return db;
  });
  const db = await holder.db;
  if (holder.prepared !== PREPARED) {
    await measure('schema', () => prepare(db));
    holder.prepared = PREPARED;
  }
  return Memory.wrap(monitored(db));
}

/** PGlite shares its existing cooperative connection. Native Postgres has a second lane. */
export async function backgroundWork<T>(work: () => Promise<T>): Promise<T> {
  const { db } = await memory();
  return db.background ? db.background(work) : work();
}
