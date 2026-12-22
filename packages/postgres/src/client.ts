// A connection to Uuli's own Postgres that answers exactly as PGlite does as memory opens it, so
// the memory package runs on either engine unchanged:
// - values come back as PGlite gives them: 64-bit integers as numbers (as bigints only past 2^53),
//   a date as the day written ("2026-11-27"), times as Date, JSON parsed, booleans, bytea as
//   Uint8Array, arrays of those parsed element by element with PGlite's own array reader, and
//   every other type as its text;
// - Dates go in as ISO text, as PGlite sends them;
// - each lane runs queries on its own connection, in the order they were asked; a transaction
//   holds a lock so two never interleave, and a query asked outside it meanwhile runs on the same
//   connection, as with PGlite.
// The connection is opened again if the server restarts; a query cut off by the restart fails
// and is not sent twice.
import pg from 'pg';
import { AsyncLocalStorage } from 'node:async_hooks';

type Row = Record<string, unknown>;

export interface Field {
  name: string;
  dataTypeID: number;
}

export interface Results<T = Row> {
  rows: T[];
  fields: Field[];
  /** Rows an INSERT, UPDATE, DELETE, COPY or MERGE touched; 0 for anything else. */
  affectedRows: number;
  rowCount?: number;
}

export interface ExecOptions {
  /** Called with each `raise notice` the statements give. */
  onNotice?: (notice: { message?: string }) => void;
}

export interface Queryable {
  query<T = Row>(sql: string, params?: unknown[]): Promise<Results<T>>;
  exec(sql: string, opts?: ExecOptions): Promise<Results[]>;
}

// PostgreSQL type ids.
const BOOL = 16;
const BYTEA = 17;
const INT8 = 20;
const INT2 = 21;
const INT4 = 23;
const OID = 26;
const JSON_ = 114;
const FLOAT4 = 700;
const FLOAT8 = 701;
const DATE = 1082;
const TIMESTAMP = 1114;
const TIMESTAMPTZ = 1184;
const JSONB = 3802;
const TEXT = 25;
const VARCHAR = 1043;
const BPCHAR = 1042;

const number = (t: string) => +t;
const bigint = (t: string) => {
  const n = BigInt(t);
  return n < Number.MIN_SAFE_INTEGER || n > Number.MAX_SAFE_INTEGER ? n : Number(n);
};
const date = (t: string) => new Date(t);
const json = (t: string) => JSON.parse(t) as unknown;
const bytea = (t: string) => {
  const hex = t.slice(2);
  return Uint8Array.from({ length: hex.length / 2 }, (_, i) =>
    parseInt(hex.substring(i * 2, (i + 1) * 2), 16)
  );
};
const text = (t: string) => t;

/**
 * PGlite's parsers, by type id. A type not here comes back as its text, as with PGlite. A date
 * stays the day written, as memory opens PGlite, never UTC midnight.
 */
const PARSERS: Record<number, (t: string) => unknown> = {
  [BOOL]: (t) => t === 't',
  [BYTEA]: bytea,
  [INT8]: bigint,
  [INT2]: number,
  [INT4]: number,
  [OID]: number,
  [FLOAT4]: number,
  [FLOAT8]: number,
  [JSON_]: json,
  [JSONB]: json,
  [DATE]: text,
  [TIMESTAMP]: date,
  [TIMESTAMPTZ]: date,
  [TEXT]: text,
  [VARCHAR]: text,
  [BPCHAR]: text
};

/** Array type ids, by the element type they hold (from pg_type). */
const ARRAYS: Record<number, number> = {
  1000: BOOL,
  1001: BYTEA,
  1016: INT8,
  1005: INT2,
  1007: INT4,
  1028: OID,
  1021: FLOAT4,
  1022: FLOAT8,
  199: JSON_,
  3807: JSONB,
  1182: DATE,
  1115: TIMESTAMP,
  1185: TIMESTAMPTZ,
  1009: TEXT,
  1015: VARCHAR,
  1014: BPCHAR
};

/**
 * PGlite's own array reader (its `arrayParser`), so nested arrays, quoting and NULL read exactly
 * as there. `el` reads each element.
 */
export function parseArray(input: string, el: (s: string) => unknown): unknown {
  const st = { i: 0, last: 0, quoted: false, str: '', p: null as string | null, char: '' };
  const read = (): unknown[] => {
    const out: unknown[] = [];
    for (; st.i < input.length; st.i++) {
      st.char = input[st.i];
      if (st.quoted) {
        if (st.char === '\\') st.str += input[++st.i];
        else if (st.char === '"') {
          out.push(el(st.str));
          st.str = '';
          st.quoted = input[st.i + 1] === '"';
          st.last = st.i + 2;
        } else st.str += st.char;
      } else if (st.char === '"') st.quoted = true;
      else if (st.char === '{') {
        st.last = ++st.i;
        out.push(read());
      } else if (st.char === '}') {
        if (st.last < st.i) {
          const u = input.slice(st.last, st.i);
          out.push(u === 'NULL' && !st.quoted ? null : el(u));
        }
        st.quoted = false;
        st.last = st.i + 1;
        break;
      } else if (st.char === ',' && st.p !== '}' && st.p !== '"') {
        const u = input.slice(st.last, st.i);
        out.push(u === 'NULL' && !st.quoted ? null : el(u));
        st.last = st.i + 1;
      }
      st.p = st.char;
    }
    if (st.last < st.i) out.push(el(input.slice(st.last, st.i + 1)));
    return out;
  };
  return read()[0];
}

function typeParser(oid: number): (t: string) => unknown {
  const p = PARSERS[oid];
  if (p) return p;
  const el = ARRAYS[oid];
  if (el !== undefined) {
    const parse = PARSERS[el];
    return (t) => parseArray(t, parse);
  }
  return text;
}

/** A parameter as PGlite sends it: Dates as ISO text, inside arrays too. */
function serialize(v: unknown): unknown {
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'bigint') return v.toString();
  if (v instanceof Uint8Array && !Buffer.isBuffer(v)) return Buffer.from(v);
  if (Array.isArray(v)) return v.map(serialize);
  return v;
}

const COUNTED = new Set(['INSERT', 'UPDATE', 'DELETE', 'COPY', 'MERGE']);

function results(r: pg.QueryResult): Results {
  return {
    rows: r.rows as Row[],
    fields: (r.fields ?? []).map((f) => ({ name: f.name, dataTypeID: f.dataTypeID })),
    affectedRows: COUNTED.has(r.command) ? (r.rowCount ?? 0) : 0,
    ...(r.rowCount !== null && r.rowCount !== undefined ? { rowCount: r.rowCount } : {})
  };
}

/** Errors that mean the connection or the server went away, not that the SQL was wrong. */
function connectionLost(e: unknown): boolean {
  const err = e as { code?: string; message?: string };
  return (
    ['ECONNRESET', 'EPIPE', 'ECONNREFUSED', 'ENOENT', '57P01', '57P02', '57P03'].includes(
      err.code ?? ''
    ) ||
    /Connection terminated|not queryable|Client has encountered a connection error/i.test(
      err.message ?? ''
    )
  );
}

export interface ConnectTo {
  socketDir: string;
  user: string;
  database: string;
  /** The session's time zone, set on every connection; the server's own (UTC) when absent. */
  timeZone?: string;
}

/** Runs `sql` on `c`, passing each notice it gives to `opts.onNotice`. */
async function execOn(c: pg.Client, sql: string, opts?: ExecOptions): Promise<Results[]> {
  const onNotice = opts?.onNotice;
  const listener = (n: { message?: string }) => onNotice?.({ message: n.message });
  if (onNotice) c.on('notice', listener);
  try {
    const r = (await c.query(sql)) as pg.QueryResult | pg.QueryResult[];
    return (Array.isArray(r) ? r : [r]).map(results);
  } finally {
    if (onNotice) c.off('notice', listener);
  }
}

/**
 * The database as the memory package uses it: `query`, `exec`, `transaction`, `close`.
 * `ensure` gives a server to connect to, starting one again if it stopped.
 */
export class NativeDb implements Queryable {
  readonly #background = new AsyncLocalStorage<boolean>();
  #other?: NativeDb;

  // Only the owning connection starts and stops the server. Route nested calls,
  // including memory() inside a processor, to the same background connection.
  background<T>(fn: () => Promise<T>): Promise<T> {
    if (this.#closed) return Promise.reject(new Error('The database is closed'));
    this.#other ??= new NativeDb(this.#ensure, async () => {});
    return this.#background.run(true, fn);
  }

  #client: pg.Client | null = null;
  #connecting: Promise<pg.Client> | null = null;
  #tx: Promise<void> = Promise.resolve();
  #closed = false;
  /** Queries and transactions under way: while there are any, the connection keeps Node alive. */
  #busy = 0;

  readonly #ensure: () => Promise<ConnectTo>;
  readonly #onClose: () => Promise<void>;

  constructor(ensure: () => Promise<ConnectTo>, onClose: () => Promise<void>) {
    this.#ensure = ensure;
    this.#onClose = onClose;
  }

  async #connection(): Promise<pg.Client> {
    if (this.#closed) throw new Error('The database is closed');
    if (this.#client) return this.#client;
    this.#connecting ??= (async () => {
      const to = await this.#ensure();
      const c = new pg.Client({
        host: to.socketDir,
        user: to.user,
        database: to.database,
        types: { getTypeParser: (oid: number) => typeParser(oid) } as pg.CustomTypesConfig
      });
      // A lost connection is opened again on the next query.
      const drop = () => {
        if (this.#client === c) this.#client = null;
      };
      c.on('error', drop);
      c.on('end', drop);
      await c.connect();
      if (to.timeZone) await c.query(`select set_config('TimeZone', $1, false)`, [to.timeZone]);
      this.#client = c;
      this.#hold(c, this.#busy > 0);
      return c;
    })().finally(() => (this.#connecting = null));
    return this.#connecting;
  }

  /**
   * An idle connection never keeps Node alive, so a script or a test ends when its work does; one
   * with work under way does, so nothing is cut off.
   */
  #hold(c: pg.Client, on: boolean): void {
    const stream = (c as unknown as { connection?: { stream?: { ref?(): void; unref?(): void } } })
      .connection?.stream;
    if (on) stream?.ref?.();
    else stream?.unref?.();
  }

  async #busyWhile<T>(fn: () => Promise<T>): Promise<T> {
    this.#busy++;
    if (this.#client) this.#hold(this.#client, true);
    try {
      return await fn();
    } finally {
      this.#busy--;
      if (this.#busy === 0 && this.#client) this.#hold(this.#client, false);
    }
  }

  #run<T>(fn: (c: pg.Client) => Promise<T>): Promise<T> {
    return this.#busyWhile(async () => {
      const c = await this.#connection();
      try {
        return await fn(c);
      } catch (e) {
        if (connectionLost(e) && this.#client === c) this.#client = null;
        throw e;
      }
    });
  }

  query<T = Row>(sql: string, params?: unknown[]): Promise<Results<T>> {
    if (this.#background.getStore()) return this.#other!.query<T>(sql, params);
    return this.#run(
      async (c) => results(await c.query(sql, params?.map(serialize))) as Results<T>
    );
  }

  exec(sql: string, opts?: ExecOptions): Promise<Results[]> {
    if (this.#background.getStore()) return this.#other!.exec(sql, opts);
    return this.#run((c) => execOn(c, sql, opts));
  }

  /** Runs `fn` in one transaction: committed when it returns, rolled back when it throws. */
  transaction<T>(fn: (tx: Queryable) => Promise<T>): Promise<T> {
    if (this.#background.getStore()) return this.#other!.transaction(fn);
    return this.#busyWhile(() => this.#transaction(fn));
  }

  async #transaction<T>(fn: (tx: Queryable) => Promise<T>): Promise<T> {
    const turn = this.#tx;
    let release!: () => void;
    this.#tx = new Promise<void>((r) => (release = r));
    await turn;
    try {
      const c = await this.#connection();
      await c.query('BEGIN');
      const tx: Queryable = {
        query: async <R = Row>(sql: string, params?: unknown[]) =>
          results(await c.query(sql, params?.map(serialize))) as Results<R>,
        exec: (sql: string, opts?: ExecOptions) => execOn(c, sql, opts)
      };
      try {
        const out = await fn(tx);
        await c.query('COMMIT');
        return out;
      } catch (e) {
        await c.query('ROLLBACK').catch(() => {});
        if (connectionLost(e) && this.#client === c) this.#client = null;
        throw e;
      }
    } finally {
      release();
    }
  }

  /** Closes the connection and, when this process started it, stops the server; held until done. */
  async close(): Promise<void> {
    if (this.#closed) return;
    await this.#busyWhile(async () => {
      this.#closed = true;
      await this.#other?.close();
      await this.#tx;
      await this.#connecting?.catch(() => {});
      await this.#client?.end().catch(() => {});
      this.#client = null;
      await this.#onClose();
    });
  }
}
