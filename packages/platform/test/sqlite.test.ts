import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { queryRows, queryText, realText, withCopy } from '../src/index.ts';

const SQLITE = fileURLToPath(new URL('../src/sqlite.ts', import.meta.url));

function tempDir(t: { after: (fn: () => void) => void }): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'uuli-sqlite-test-')));
  // Windows will not delete a file a query still has open, for the moment a killed one takes to end.
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  return dir;
}

/** A small database another app might own: one row of each kind of value. */
function fixture(dir: string): string {
  const file = join(dir, 'other app é.db');
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE t (id INTEGER, name TEXT, score REAL, note TEXT, data BLOB);
    INSERT INTO t VALUES (1, 'Café', 2.0, NULL, x'48C3A9');
    INSERT INTO t VALUES (9007199254740993, 'big', 1e20, 'tiny', NULL);
    INSERT INTO t VALUES (3, 'small', 1.5e-7, '', x'FF');`);
  db.close();
  return file;
}

test('queryRows gives plain objects valued as sqlite3 -json gave them', async (t) => {
  const file = fixture(tempDir(t));
  const r = await queryRows(file, 'SELECT id, name, score, note, data, hex(data) AS h FROM t');
  assert.deepEqual(r, {
    ok: true,
    rows: [
      { id: 1, name: 'Café', score: 2, note: null, data: 'Hé', h: '48C3A9' },
      // JSON.parse rounded a large integer to the nearest double; so does this.
      { id: 9007199254740992, name: 'big', score: 1e20, note: 'tiny', data: null, h: '' },
      { id: 3, name: 'small', score: 1.5e-7, note: '', data: '�', h: 'FF' }
    ]
  });
});

test('queryText gives each value as sqlite3 list mode printed it', async (t) => {
  const file = fixture(tempDir(t));
  const r = await queryText(file, 'SELECT id, name, score, note, hex(data) FROM t');
  assert.deepEqual(r, {
    ok: true,
    rows: [
      ['1', 'Café', '2.0', '', '48C3A9'],
      ['9007199254740993', 'big', '1.0e+20', 'tiny', ''],
      ['3', 'small', '1.5e-07', '', 'FF']
    ]
  });
});

test('realText writes a REAL with 15 significant digits, the way SQLite does', () => {
  assert.equal(realText(0.1), '0.1');
  assert.equal(realText(-2.5), '-2.5');
  assert.equal(realText(1 / 3), '0.333333333333333');
  assert.equal(realText(123456789012345), '123456789012345.0');
  assert.equal(realText(1e15), '1.0e+15');
  assert.equal(realText(0.0001), '0.0001');
  assert.equal(realText(0.00001), '1.0e-05');
});

test('a missing database gives SQLite own error, which callers read as missing', async (t) => {
  const r = await queryRows(join(tempDir(t), 'none.db'), 'SELECT 1');
  assert.deepEqual(r, { ok: false, error: 'unable to open database file' });
});

test('databases are opened read-only, so a write fails and changes nothing', async (t) => {
  const file = fixture(tempDir(t));
  const r = await queryRows(file, "INSERT INTO t VALUES (4, 'new', 0, NULL, NULL)");
  assert.deepEqual(r, { ok: false, error: 'attempt to write a readonly database' });
  assert.deepEqual(await queryText(file, 'SELECT count(*) FROM t'), { ok: true, rows: [['3']] });
});

// Counts for ever: only a kill stops it.
const ENDLESS =
  'WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c) SELECT count(*) FROM c';

/**
 * The app's exit code, or null when it is still running after `ms`. Then the app and the query
 * it started are both stopped, so a failing test leaves no endless query behind.
 */
function exitWithin(app: ChildProcess, ms: number): Promise<number | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      const pid = app.pid;
      if (pid && process.platform === 'win32') {
        const taskkill = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe');
        spawnSync(taskkill, ['/pid', String(pid), '/t', '/f'], { stdio: 'ignore' });
      } else if (pid) {
        process.kill(-pid, 'SIGKILL');
      }
      resolve(null);
    }, ms);
    app.once('exit', (code) => {
      clearTimeout(timer);
      resolve(code);
    });
  });
}

test(
  'a query past its time limit answers "timed out" at once and is killed, so the app can exit',
  { timeout: 30_000 },
  async (t) => {
    const dir = tempDir(t);
    const file = fixture(dir);
    // A separate Node process stands in for the app: it runs the endless query with a short
    // limit, writes the answer and how long it took, and has nothing left to do. It exits only
    // once the query is stopped. The query never runs in this test's own process, which nothing
    // could stop if the kill were missing.
    const app = join(dir, 'app.mjs');
    const answer = join(dir, 'answer.json');
    writeFileSync(
      app,
      `import { writeFileSync } from 'node:fs';
      import { queryText } from ${JSON.stringify(pathToFileURL(SQLITE).href)};
      const asked = Date.now();
      const r = await queryText(${JSON.stringify(file)}, ${JSON.stringify(ENDLESS)}, { timeoutMs: 200 });
      writeFileSync(${JSON.stringify(answer)}, JSON.stringify({ r, ms: Date.now() - asked }));`
    );
    const env = { ...process.env };
    delete env.NODE_OPTIONS;
    const started = Date.now();
    // No pipes to this test: a query left running would hold one open and keep the test waiting.
    // Off Windows the app leads its own process group, so it and its query can be stopped together.
    const child = spawn(process.execPath, [app], {
      env,
      stdio: 'ignore',
      detached: process.platform !== 'win32',
      windowsHide: true
    });
    const code = await exitWithin(child, 10_000);
    const took = Date.now() - started;
    const { r, ms } = JSON.parse(readFileSync(answer, 'utf8'));
    assert.deepEqual(r, { ok: false, error: 'timed out' });
    assert.ok(ms < 1_000, `the answer came ${ms} ms after the query was asked, limit 200 ms`);
    assert.notEqual(code, null, 'the app was still running 10 s after it started');
    assert.equal(code, 0);
    assert.ok(took < 5_000, `the app exited ${took} ms after it started`);
  }
);

test('withCopy reads a copy that includes the WAL, then deletes the copy', async (t) => {
  const dir = tempDir(t);
  const source = join(dir, 'live.db');
  // The owning app is still running: its newest rows are only in the WAL file.
  const owner = new DatabaseSync(source);
  let copy = '';
  let r;
  try {
    owner.exec(`PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0;
      CREATE TABLE t (x); INSERT INTO t VALUES ('newest');`);
    r = await withCopy(source, async (path) => {
      copy = path;
      return queryText(path, 'SELECT x FROM t');
    });
  } finally {
    owner.close();
  }
  assert.deepEqual(r, { ok: true, value: { ok: true, rows: [['newest']] } });
  assert.notEqual(dirname(copy), dir);
  assert.equal(existsSync(dirname(copy)), false, 'the temp folder is gone');
});

test('withCopy deletes the copy when the query on it times out', async (t) => {
  const source = fixture(tempDir(t));
  let copy = '';
  const r = await withCopy(source, async (path) => {
    copy = path;
    return queryText(path, ENDLESS, { timeoutMs: 300 });
  });
  assert.deepEqual(r, { ok: true, value: { ok: false, error: 'timed out' } });
  assert.equal(existsSync(dirname(copy)), false, 'the temp folder is gone');
});

test('withCopy deletes the copy when the reader throws', async (t) => {
  const source = fixture(tempDir(t));
  let copy = '';
  await assert.rejects(
    withCopy(source, async (path) => {
      copy = path;
      throw new Error('the reader failed');
    }),
    /the reader failed/
  );
  assert.equal(existsSync(dirname(copy)), false, 'the temp folder is gone');
});

test('withCopy of a missing database says missing and never calls the reader', async (t) => {
  let called = false;
  const r = await withCopy(join(tempDir(t), 'none.db'), async () => (called = true));
  assert.deepEqual(r, { ok: false, reason: 'missing' });
  assert.equal(called, false);
});
