// The database as memory uses it: what PGlite gives and what Uuli's own Postgres
// (@uuli/postgres) gives alike, so every query in memory and the core runs on either engine.
// `query` takes one statement with $1-style parameters; `exec` runs several, with none.

export interface Results<T = Record<string, unknown>> {
  rows: T[];
  /** Rows an INSERT, UPDATE, DELETE, COPY or MERGE touched. */
  affectedRows?: number;
  fields: { name: string; dataTypeID: number }[];
}

export interface ExecOptions {
  /** Called with each `raise notice` the statements give. */
  onNotice?: (notice: { message?: string }) => void;
}

export interface Tx {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<Results<T>>;
  exec(sql: string, opts?: ExecOptions): Promise<Results[]>;
}

export interface Db extends Tx {
  background?<T>(work: () => Promise<T>): Promise<T>;
  /** Runs `fn` in one transaction: committed when it returns, rolled back when it throws. */
  transaction<T>(fn: (tx: Tx) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}
