import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isDict, parsePlistXml, readPlist } from '../src/util/plist.ts';
import { queryCopy, withCopy } from '../src/util/sqlite.ts';
import { NO_CHMOD_DENY, notMac, sqlite, tempHome, writeBinaryPlist } from './helpers.ts';

let home: string;
let cleanup: () => void;

// macOS and Linux take the temp folder from TMPDIR, Windows from TEMP.
const TEMP_VARS = ['TMPDIR', 'TEMP'] as const;
const savedTmp: Partial<Record<(typeof TEMP_VARS)[number], string>> = {};
before(() => {
  ({ home, cleanup } = tempHome());
  const tmp = join(home, 'tmp');
  mkdirSync(tmp);
  for (const v of TEMP_VARS) {
    savedTmp[v] = process.env[v];
    process.env[v] = tmp;
  }
});
after(() => {
  for (const v of TEMP_VARS) {
    if (savedTmp[v] === undefined) delete process.env[v];
    else process.env[v] = savedTmp[v];
  }
  cleanup();
});

/** Copies made under this file's own temp folder, so parallel test files cannot disturb the count. */
const copies = () => readdirSync(tmpdir()).filter((n) => n.startsWith('uuli-db-')).length;

test('parsePlistXml reads dicts, arrays, numbers, booleans, dates and data', () => {
  const v = parsePlistXml(
    '<?xml version="1.0"?><plist version="1.0"><dict><key>Name</key><string>Tom &amp; Jo</string><key>n</key><integer>3</integer><key>ok</key><true/><key>list</key><array><real>1.5</real><false/></array><key>when</key><date>2026-01-02T03:04:05Z</date><key>blob</key><data>aGk=</data><key>empty</key><dict/></dict></plist>'
  );
  assert.ok(isDict(v));
  assert.equal(v.Name, 'Tom & Jo');
  assert.equal(v.n, 3);
  assert.equal(v.ok, true);
  assert.deepEqual(v.list, [1.5, false]);
  assert.equal((v.when as Date).toISOString(), '2026-01-02T03:04:05.000Z');
  assert.equal((v.blob as Buffer).toString(), 'hi');
  assert.deepEqual(v.empty, {});
});

test(
  'readPlist reads a binary plist and gives null for a missing one',
  { skip: notMac('plutil') },
  async () => {
    const path = join(home, 'p.plist');
    writeBinaryPlist(path, '<dict><key>a</key><array><string>x</string></array></dict>');
    assert.deepEqual(await readPlist(path), { a: ['x'] });
    assert.equal(await readPlist(join(home, 'nope.plist')), null);
  }
);

test('queryCopy reads a copy and deletes it', async () => {
  const db = join(home, 'q.db');
  sqlite(db, "create table t (a text, b integer); insert into t values ('x', 1), ('y', 2);");
  const before = copies();
  const r = await queryCopy(db, 'select a, b from t order by b');
  assert.equal(copies(), before, 'the temp copy is gone');
  assert.ok(r.ok);
  assert.deepEqual(r.value, [
    { a: 'x', b: 1 },
    { a: 'y', b: 2 }
  ]);
  const bad = await queryCopy(db, 'select * from missing_table');
  assert.ok(bad.ok);
  assert.equal(bad.value, null);
  assert.deepEqual(await queryCopy(join(home, 'none.db'), 'select 1'), {
    ok: false,
    reason: 'missing'
  });
});

test('a copy the system refuses says denied', { skip: NO_CHMOD_DENY }, async () => {
  const before = copies();
  const locked = join(home, 'locked.db');
  writeFileSync(locked, 'x');
  chmodSync(locked, 0o000);
  assert.deepEqual(await withCopy(locked, async () => 1), { ok: false, reason: 'denied' });
  assert.equal(copies(), before);
});
