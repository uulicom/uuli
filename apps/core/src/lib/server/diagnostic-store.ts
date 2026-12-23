import { DAY_MS } from '@uuli/contract';
import { DatabaseSync } from 'node:sqlite';
import { chmodSync, lstatSync, mkdirSync, openSync, closeSync, constants, statSync } from 'node:fs';
import { join } from 'node:path';
import { validate, type Row } from './diagnostic-events.ts';

export const HISTORY_MS = 7 * DAY_MS;
export const LIMIT = 25_000_000;

// A single disposable database. Keep it out of memory, backups and all legacy log files.
export function openHistory(dir: string, now = Date.now, limit = LIMIT) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const folder = lstatSync(dir);
  if (!folder.isDirectory() || (process.getuid && folder.uid !== process.getuid()))
    throw new Error('Invalid diagnostics directory');
  chmodSync(dir, 0o700);
  const file = join(dir, 'history.sqlite');
  const fd = openSync(file, constants.O_CREAT | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600);
  closeSync(fd);
  const info = lstatSync(file);
  if (!info.isFile() || info.nlink !== 1 || (process.getuid && info.uid !== process.getuid()))
    throw new Error('Invalid diagnostics file');
  chmodSync(file, 0o600);
  const db = new DatabaseSync(file);
  const pageSize = Number(db.prepare('PRAGMA page_size').get()?.page_size);
  db.exec(`PRAGMA journal_mode=MEMORY; PRAGMA temp_store=MEMORY; PRAGMA secure_delete=ON;
 PRAGMA auto_vacuum=FULL; PRAGMA max_page_count=${Math.floor(limit / pageSize)};
 CREATE TABLE IF NOT EXISTS history(seq INTEGER PRIMARY KEY, stamp INTEGER NOT NULL, body TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS expiry ON history(stamp);`);
  const remove = db.prepare('DELETE FROM history WHERE stamp < ? OR stamp > ?');
  const prune = () => {
    const t = now();
    remove.run(t - HISTORY_MS, t + 60000);
  };
  const insert = db.prepare('INSERT INTO history(stamp,body) VALUES(?,?)');
  const trim = db.prepare(
    'DELETE FROM history WHERE seq IN (SELECT seq FROM history ORDER BY seq LIMIT 512)'
  );
  // Older installations can be right at the page limit before the request index exists.
  // Make room in the disposable history only. Keep consent, receipts and the outbox intact.
  function withSpace<T>(write: () => T): T {
    for (;;) {
      try {
        return write();
      } catch (e) {
        if ((e as { errcode?: number }).errcode !== 13 || !trim.run().changes) throw e;
      }
    }
  }
  try {
    prune();
    withSpace(() =>
      db.exec(`CREATE TABLE IF NOT EXISTS reporting(name TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS spans ON history(json_extract(body,'$.request')) WHERE json_valid(body);`)
    );
  } catch (error) {
    db.close();
    throw error;
  }
  function add(input: unknown) {
    const row = validate(input);
    if (!row) return false;
    const at = Date.parse(row.at);
    if (at < now() - HISTORY_MS || at > now() + 60000) return false;
    const body = JSON.stringify(row);
    withSpace(() => insert.run(at, body));
    return true;
  }
  function* rows(since: number, until = now()) {
    const floor = Math.max(since, now() - HISTORY_MS);
    const ceiling = Math.min(until, now());
    const query = db.prepare(
      'SELECT seq,body FROM history NOT INDEXED WHERE seq>? AND stamp BETWEEN ? AND ? ORDER BY seq LIMIT 256'
    );
    const last = Number(db.prepare('SELECT MAX(seq) AS last FROM history').get()?.last ?? 0);
    let cursor = 0;
    while (cursor < last) {
      const batch = query.all(cursor, floor, ceiling);
      if (!batch.length) break;
      for (const { body, seq } of batch) {
        cursor = Number(seq);
        if (cursor > last) return;
        try {
          const row = validate(JSON.parse(String(body)));
          if (row && Date.parse(row.at) >= floor && Date.parse(row.at) <= ceiling) yield row;
        } catch {
          /* Skip corrupt records. */
        }
      }
    }
  }
  function read(since: number, until = now()) {
    return Array.from(rows(since, until));
  }
  function incident(request: string) {
    const found = db
      .prepare(
        "SELECT stamp FROM history WHERE json_valid(body) AND json_extract(body,'$.event')='chat.failed' AND json_extract(body,'$.request')=? ORDER BY seq DESC LIMIT 1"
      )
      .get(request);
    return found ? Number(found.stamp) : null;
  }
  function parseRows(rows: ReturnType<typeof queryRows>) {
    return rows.flatMap(({ body }) => {
      try {
        const row = validate(JSON.parse(String(body)));
        return row ? [row] : [];
      } catch {
        return [];
      }
    });
  }
  function queryRows(sql: string, ...args: (string | number)[]) {
    return db.prepare(sql).all(...args);
  }
  function failure(reference: string, request: string) {
    return parseRows(
      queryRows(
        `SELECT body FROM history WHERE json_valid(body)
      AND json_extract(body,'$.reference')=? AND json_extract(body,'$.request')=? AND stamp>=? ORDER BY seq DESC LIMIT 1`,
        reference,
        request,
        now() - HISTORY_MS
      )
    )[0];
  }
  function slice(primary: Row, since: number) {
    const at = Date.parse(primary.at);
    const start = Math.max(now() - HISTORY_MS, since);
    const same = parseRows(
      queryRows(
        `SELECT body FROM history WHERE json_valid(body)
      AND json_extract(body,'$.request')=? AND stamp>=? ORDER BY seq DESC LIMIT 200`,
        primary.request,
        start
      )
    );
    const before = parseRows(
      queryRows(
        `SELECT body FROM history WHERE stamp BETWEEN ? AND ?
      AND json_valid(body) AND json_extract(body,'$.level') IN ('warn','error')
      AND json_extract(body,'$.event') IN ('app.resources','read.slow','database.operation','run.step')
      ORDER BY stamp DESC LIMIT 40`,
        Math.max(start, at - 60000),
        at
      )
    );
    return [
      ...same,
      ...before.filter(
        (row) =>
          row.request !== primary.request &&
          (row.event !== 'run.step' || ('step' in row.data && row.data.step === 'stall'))
      )
    ];
  }
  function failures() {
    return parseRows(
      queryRows(
        `SELECT body FROM history WHERE json_valid(body)
      AND json_extract(body,'$.level')='error' AND stamp>=?
      ORDER BY seq DESC LIMIT 10`,
        now() - HISTORY_MS
      )
    ).filter((r) => r.reference);
  }
  const reporting = {
    read: (key: string) => db.prepare('SELECT value FROM reporting WHERE name=?').get(key)?.value,
    write: (key: string, value: string) =>
      withSpace(() =>
        db.prepare('INSERT OR REPLACE INTO reporting(name,value) VALUES(?,?)').run(key, value)
      )
  };
  return {
    add,
    slice,
    failures,
    failure,
    reporting,
    read,
    rows,
    incident,
    prune,
    bytes: () => statSync(file).size,
    clear: () => db.exec('DELETE FROM history; DELETE FROM reporting'),
    close: () => db.close(),
    interrupted: () => {
      const last = db
        .prepare(
          "SELECT json_extract(body,'$.event') AS kind FROM history WHERE json_valid(body) AND json_extract(body,'$.event') IN ('app.start','app.stop') ORDER BY seq DESC LIMIT 1"
        )
        .get();
      return last?.kind === 'app.start';
    }
  };
}
export type History = ReturnType<typeof openHistory>;
