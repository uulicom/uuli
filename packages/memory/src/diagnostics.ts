import type { Db, Tx } from './db.ts';

type Operation =
  'connect' | 'migration' | 'schema' | 'read' | 'write' | 'other' | 'transaction' | 'fallback';
type Report = { operation: Operation; ms: number; failed: boolean };
let notify: ((event: Report) => void) | undefined;

export function observeDatabase(observer?: typeof notify) {
  notify = observer;
}

export async function measure<T>(operation: Operation, work: () => Promise<T>): Promise<T> {
  if (!notify) return work();
  const start = performance.now();
  let failed = false;
  try {
    return await work();
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    const ms = Math.round(performance.now() - start);
    if (
      failed ||
      ms >= 250 ||
      operation === 'connect' ||
      operation === 'schema' ||
      operation === 'migration' ||
      operation === 'fallback'
    ) {
      try {
        notify?.({ operation, ms, failed });
      } catch {
        /* Observers must never affect a query. */
      }
    }
  }
}

// Return a fixed category. No query, bindings, result or driver error reaches the observer.
function category(sql: string): Operation {
  if (/^\s*(?:select|show|values)\b/i.test(sql)) return 'read';
  if (/^\s*(?:insert|update|delete|merge)\b/i.test(sql)) return 'write';
  return 'other';
}
const wrapped = new WeakSet<Tx>();
function instrument(tx: Tx) {
  if (wrapped.has(tx)) return;
  wrapped.add(tx);
  const query = tx.query.bind(tx),
    exec = tx.exec.bind(tx);
  tx.query = <T>(sql: string, args?: unknown[]) =>
    measure(category(sql), () => query<T>(sql, args));
  tx.exec = (sql, opts) => measure(category(sql), () => exec(sql, opts));
}
export function monitored(db: Db) {
  if (!notify || wrapped.has(db)) return db;
  instrument(db);
  const transaction = db.transaction.bind(db);
  db.transaction = <T>(fn: (tx: Tx) => Promise<T>) =>
    measure('transaction', () =>
      transaction((tx) => {
        instrument(tx);
        return fn(tx);
      })
    );
  return db;
}
