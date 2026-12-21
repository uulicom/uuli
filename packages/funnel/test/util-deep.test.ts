import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isDict, parsePlistXml, readPlist } from '../src/util/plist.ts';
import { queryCopy, withCopy } from '../src/util/sqlite.ts';
import {
  credentialMatch,
  hasRandomString,
  looksLikeOneTimeCode,
  looksSecret
} from '../src/util/secrets.ts';
import { BUILTIN_GUARDRAILS, decideText, namesSecret } from '../src/guard.ts';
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

test('looksSecret catches keys, tokens, passwords and random strings, not plain prose', () => {
  for (const s of [
    'use this key sk-proj-abcdefghijklmnop1234567890',
    'my password is hunter2',
    'token ghp' + '_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123',
    'AKIA' + 'ABCDEFGHIJKLMNOP is the id',
    'connect to postgres://admin:s3cret@db.example.com/app',
    'here: Zx8qP2mN7vR4tY1uW9sK3jH6gF5dA0bC'
  ])
    assert.equal(looksSecret(s), true, s);
  for (const s of [
    'Help me plan a birthday party for my nephew',
    'fix the failing test in commit 3f2c9ab1e4d5c6b7a8f9e0d1c2b3a4f5e6d7c8b9',
    'rename recently-opened-paths-list in the settings file',
    'session 123e4567-e89b-12d3-a456-426614174000 is done'
  ])
    assert.equal(looksSecret(s), false, s);
  assert.equal(hasRandomString('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'), false);
});

test('readable paths are ordinary text but opaque components and nearby credentials still warn', () => {
  const handoff = '~/Downloads/Uuli-Token-Efficiency-Handoff.md';
  const key = 'Zx8qP2mN7vR4tY1u' + 'W9sK3jH6gF5dA0bC';
  for (const path of [
    handoff,
    '/Users/Robin/Documents/Project-Plan-2026.txt',
    './docs/decisions/2026-12-17_Review-Drafts.md',
    'apps/core/src/lib/server/ai/Read-File.ts',
    '~/Documents/Release-Notes-2026/README.md',
    '~/Documents/Research/Market-Review-Q2-2026.md',
    '~/Sources/project-name/src/lib/SessionManager.svelte',
    'apps/core/src/lib/chats/WorkSession.svelte',
    '~/Uuli Worktrees/garden-efab12345678',
    '~/Desktop/Friday-Meeting-Notes-v2.md'
  ]) {
    assert.equal(credentialMatch('Read ' + path + ' and run the tests.'), undefined, path);
    assert.equal(looksSecret('Open "' + path + '"'), false, path);
  }
  for (const text of [
    '~/Downloads/' + key + '.md',
    '/Users/Robin/' + key + '/report.pdf',
    handoff + '?' + 'token=example',
    handoff + '#' + key,
    'password: ' + handoff,
    handoff + ' and ' + key,
    key + ' then ' + handoff,
    '~/Downloads/ghp' + '_' + 'a'.repeat(32) + '.md',
    'https://example.org/report?value=' + key,
    'Read ' + handoff + ' then use the login code 482913'
  ])
    assert.ok(credentialMatch(text), text);
  const mixed = 'Open ' + handoff + ' then check ' + key;
  assert.deepEqual(credentialMatch(mixed), { rule: 'random-string', index: mixed.indexOf(key) });
});

test('a port and lowercase preview path are ordinary words, with secrets still checked', () => {
  const page = 'http://127.0.0.1:4311/this-page-does-not-exist';
  for (const url of [
    page,
    '4311/this-page-does-not-exist',
    'https://localhost:5173/gallery/a-second-example-page/'
  ]) {
    assert.equal(credentialMatch(url), undefined);
    assert.equal(looksSecret('Open ' + url), false);
  }
  const key = 'Zx8qP2mN7vR4tY1u' + 'W9sK3jH6gF5dA0bC';
  for (const value of [
    page + '/' + key,
    page + '?value=' + key,
    page + '#' + key,
    'password: ' + page,
    page + '/sk-' + 'a'.repeat(26),
    page + ' plus ' + key
  ]) {
    assert.ok(credentialMatch(value));
  }
});

test('a public URL with word slugs and a year still checks for secrets in and around it', () => {
  const page = 'https://www.example.com/garden-school-river-park-club/class-1984/';
  const key = 'Zx8qP2mN7vR4tY1u' + 'W9sK3jH6gF5dA0bC';
  assert.equal(looksSecret('Can you find the class photos on ' + page + ' for tomorrow?'), false);
  for (const suffix of [key, '?id=' + key, '#' + key, ' and ' + key, '?token=sample']) {
    assert.equal(looksSecret(page + suffix), true);
  }
  assert.equal(looksSecret('password: ' + page), true);
  const title = 'https://www.example.com/Garden-School-River-Park-Club/Class-1984/';
  assert.equal(looksSecret('Find photos at ' + title), false);
  assert.equal(looksSecret('See https://example.org/obituary/Robin-Example/'), false);
  for (const suffix of [key, '?id=' + key, '#' + key, ' and ' + key, '?token=sample']) {
    assert.equal(looksSecret(title + suffix), true);
  }
});

test('Linear issue links in screenshots still check credentials in and around the link', () => {
  const issue = 'linear.app/bluegarden/issue/PLANT-3721';
  const key = 'Zx8qP2mN7vR4tY1u' + 'W9sK3jH6gF5dA0bC';
  assert.equal(looksSecret('Posted a comment (' + issue + '/test-issu...)'), false);
  assert.equal(looksSecret('https://' + issue + '/test-issue-for-garden'), false);
  assert.equal(looksSecret(issue + '/' + key), true);
  assert.equal(looksSecret(issue + '?token=' + key), true);
  assert.equal(looksSecret(issue + ' and ' + key), true);
  assert.equal(looksSecret('password: ' + issue), true);
});

test('credential values hold, and ordinary prose can discuss credentials', () => {
  const rules = BUILTIN_GUARDRAILS.filter((r) => r.category === 'credentials');
  for (const [held, examples] of [
    [
      true,
      [
        'the wifi password is plum-kettle-88',
        'password: orchard42',
        'api_key=abc123xyz',
        'password:\\norchard42',
        'Authorization: Bearer short-token'
      ]
    ],
    [
      false,
      [
        'Change my email password tonight',
        'Rotate the webhook signing secret before Friday',
        'Ask for a new API token',
        'Copy the .env from the old laptop'
      ]
    ]
  ] as const) {
    for (const s of examples) {
      assert.equal(looksSecret(s), held, s);
      assert.equal(decideText({ text: s, handles: [] }, rules).action !== 'keep', held, s);
    }
  }
  assert.equal(namesSecret('password'), true, 'a sign-in URL component');
});

test('looksLikeOneTimeCode catches sign-in codes, not plans, times or phone numbers', () => {
  for (const s of [
    'G-482913 is your Google verification code.',
    'Your Google verification code is 482913. Don’t share it with anyone.',
    "482913 is your Instagram code. Don't share it.",
    'Your WhatsApp code: 482-913',
    'Your Chase one-time passcode is 48291367. It expires in 10 minutes.',
    'Use 4821 to sign in to Uber.',
    'Your login code is 482 913',
    'Your door code is 4821',
    // The word and the shape are enough: what the code is for is not read.
    'Door code 4821, see you at 7'
  ])
    assert.equal(looksLikeOneTimeCode(s), true, s);
  for (const s of [
    'Can you send me the code review notes by 5?',
    'Meeting moved to 14:30, bring the security badge',
    'Call me on 555 555 0134 about the login page',
    'The invoice for $4821 is attached',
    'Hey can you send me the code you just got? Wrong number sorry'
  ])
    assert.equal(looksLikeOneTimeCode(s), false, s);
});
