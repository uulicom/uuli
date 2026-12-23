// A scan at a past day reads nothing dated after it: a browser visit or bookmark, a commit, a
// file and a message from 10 days back are read at a scan 5 days back, and the same from 1 day
// back are not. Everything lives in a temp home; every name and address is made up.
import '../../platform/test/mac-fixtures.ts';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { RawItem } from '@uuli/contract';
const { browserScanner } = await import('../src/scanners/browser.ts');
const { filesScanner } = await import('../src/scanners/files.ts');
const { findGit, gitScanner } = await import('../src/scanners/git.ts');
import { setTimeout as delay } from 'node:timers/promises';
const { messagesScanner } = await import('../src/scanners/messages.ts');
import type { Msg } from '../src/messages/read.ts';
const { NOTIFICATIONS_DB, WHATSAPP_DB, readAlerts, readIMessage, readWhatsApp } =
  await import('../src/messages/read.ts');
const { runScan } = await import('../src/index.ts');
import { ctxFor, tempHome } from './helpers.ts';

const DAY = 86_400_000;
const REAL_NOW = Date.now();
const TEN_DAYS_BACK = new Date(REAL_NOW - 10 * DAY);
const EIGHT_DAYS_BACK = new Date(REAL_NOW - 8 * DAY);
const ONE_DAY_BACK = new Date(REAL_NOW - 1 * DAY);
/** The scan's day: between the two. */
const SCAN_DAY = new Date(REAL_NOW - 5 * DAY);

const chromiumTime = (d: Date) => (Math.floor(d.getTime() / 1000) + 11_644_473_600) * 1_000_000;
const appleSeconds = (d: Date) => Math.floor(d.getTime() / 1000) - 978_307_200;
const appleNs = (d: Date) => BigInt(appleSeconds(d)) * 1_000_000_000n;

let home: string;
let cleanup: () => void;

before(() => {
  ({ home, cleanup } = tempHome());
  // The browser scanner's and the alerts reader's temp copies land in this file's own folder.
  const scratch = join(home, 'tmp');
  mkdirSync(scratch);
  process.env.TMPDIR = scratch;
});

after(() => cleanup());

/**
 * A Chrome profile with a visit and a bookmark at the old harbor 10 days back, and two visits
 * (one a search) and a bookmark at the new harbor 1 day back.
 */
function chromeProfile(at: string): void {
  const profile = join(at, 'Library', 'Application Support', 'Google', 'Chrome', 'Default');
  mkdirSync(profile, { recursive: true });
  execFileSync('/usr/bin/sqlite3', [
    join(profile, 'History'),
    [
      'create table urls (id integer primary key, url text, title text, visit_count integer, last_visit_time integer);',
      'create table visits (id integer primary key, url integer, visit_time integer, visit_duration integer);',
      'create table keyword_search_terms (keyword_id integer, url_id integer, term text, normalized_term text);',
      `insert into urls (id, url, title) values (1, 'https://old-harbor.example/ferry', 'Winter ferry times at the old harbor');`,
      `insert into urls (id, url, title) values (2, 'https://new-harbor.example/ferry', 'Summer ferry times at the new harbor');`,
      `insert into urls (id, url, title) values (3, 'https://www.google.com/search?q=new+harbor+kayak', 'new harbor kayak - Google Search');`,
      `insert into visits (url, visit_time) values (1, ${chromiumTime(TEN_DAYS_BACK)});`,
      `insert into visits (url, visit_time) values (2, ${chromiumTime(ONE_DAY_BACK)});`,
      `insert into visits (url, visit_time) values (3, ${chromiumTime(ONE_DAY_BACK)});`,
      `insert into keyword_search_terms values (2, 3, 'new harbor kayak', 'new harbor kayak');`
    ].join('\n')
  ]);
  writeFileSync(
    join(profile, 'Bookmarks'),
    JSON.stringify({
      roots: {
        bookmark_bar: {
          type: 'folder',
          name: 'Bookmarks bar',
          children: [
            {
              type: 'url',
              name: 'Lighthouse tours at the old harbor',
              url: 'https://old-harbor.example/lighthouse',
              date_added: String(chromiumTime(TEN_DAYS_BACK))
            },
            {
              type: 'url',
              name: 'Lighthouse tours at the new harbor',
              url: 'https://new-harbor.example/lighthouse',
              date_added: String(chromiumTime(ONE_DAY_BACK))
            }
          ]
        }
      }
    })
  );
}

test('the browser scanner reads no visit or bookmark dated after the scan day', async () => {
  chromeProfile(home);
  const items = await browserScanner.run(ctxFor(home, [], SCAN_DAY, { searches: true }));
  const read = JSON.stringify(items);
  assert.ok(items.some((i) => i.kind === 'domain' && i.key === 'old-harbor.example'));
  assert.match(read, /old harbor/);
  assert.doesNotMatch(read, /new-harbor|new harbor/);
});

test('the browsing hours count no visit after the scan day', async () => {
  const own = tempHome();
  try {
    chromeProfile(own.home);
    const items = await browserScanner.run(ctxFor(own.home, [], SCAN_DAY));
    const hours = items.find((i) => i.key === 'browser-hours');
    assert.equal(hours?.weight, 1);
  } finally {
    own.cleanup();
  }
});

const ROBIN = { name: 'Robin Fictional', email: 'robin@example.com' };
const SAM = { name: 'Sam Invented', email: 'sam@example.com' };

interface FakeCommit {
  subject: string;
  authored: Date;
  committed: Date;
  /** Author and committer; Robin, the user, when not given. */
  by?: { name: string; email: string };
}

/**
 * A repo at `<home>/<folder>/harbor` holding these commits in order, with Robin as the user in
 * the home's git config. Returns the folder to pick.
 */
async function gitRepo(folder: string, commits: FakeCommit[]): Promise<string> {
  const git = await findGit();
  assert.ok(git, 'git must be installed to run this test');
  process.env.XDG_CONFIG_HOME = join(home, '.config');
  writeFileSync(
    join(home, '.gitconfig'),
    `[user]\n\tname = ${ROBIN.name}\n\temail = ${ROBIN.email}\n[commit]\n\tgpgsign = false\n`
  );
  const root = join(home, folder);
  const repo = join(root, 'harbor');
  mkdirSync(repo, { recursive: true });
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, GIT_CONFIG_NOSYSTEM: '1' };
  delete env.GIT_CONFIG_GLOBAL;
  const sh = (args: string[], extra: NodeJS.ProcessEnv = {}) =>
    execFileSync(git, args, { cwd: repo, env: { ...env, ...extra }, stdio: 'pipe' });
  if (!existsSync(join(repo, '.git'))) {
    sh(['init', '-q', '-b', 'main']);
    // Git's own upkeep off, so no git process still writes in the home once the setup is done.
    sh(['config', 'maintenance.auto', 'false']);
    sh(['config', 'gc.auto', '0']);
  }
  commits.forEach((c, i) => {
    const by = c.by ?? ROBIN;
    writeFileSync(join(repo, `${i}.txt`), c.subject);
    sh(['add', `${i}.txt`]);
    sh(['commit', '-q', '-m', c.subject], {
      GIT_AUTHOR_NAME: by.name,
      GIT_AUTHOR_EMAIL: by.email,
      GIT_COMMITTER_NAME: by.name,
      GIT_COMMITTER_EMAIL: by.email,
      GIT_AUTHOR_DATE: c.authored.toISOString(),
      GIT_COMMITTER_DATE: c.committed.toISOString()
    });
  });
  return root;
}

const OLD_COMMIT: FakeCommit = {
  subject: 'Fix the old ferry timetable',
  authored: TEN_DAYS_BACK,
  committed: TEN_DAYS_BACK
};

async function commitSubjects(folder: string): Promise<string[]> {
  const items = await gitScanner.run(ctxFor(home, [folder], SCAN_DAY));
  return items.filter((i) => i.kind === 'commit').map((i) => i.body ?? '');
}

test('the git scanner reads no commit dated after the scan day', async () => {
  const folder = await gitRepo('code', [
    OLD_COMMIT,
    { subject: 'Add the new ferry timetable', authored: ONE_DAY_BACK, committed: ONE_DAY_BACK }
  ]);
  assert.deepEqual(await commitSubjects(folder), ['Fix the old ferry timetable']);
});

test('a commit rewritten after the scan day is left out, though its author date is before it', async () => {
  // Only git's own committer date bound can leave this one out.
  const folder = await gitRepo('rewritten', [
    OLD_COMMIT,
    { subject: 'Rebase the ferry timetable', authored: EIGHT_DAYS_BACK, committed: ONE_DAY_BACK }
  ]);
  assert.deepEqual(await commitSubjects(folder), ['Fix the old ferry timetable']);
});

test('a commit authored after the scan day is left out, though git dates it before', async () => {
  // Only the scanner's own author date check can leave this one out.
  const folder = await gitRepo('skewed', [
    OLD_COMMIT,
    {
      subject: 'Plan the ferry timetable ahead',
      authored: ONE_DAY_BACK,
      committed: EIGHT_DAYS_BACK
    }
  ]);
  assert.deepEqual(await commitSubjects(folder), ['Fix the old ferry timetable']);
});

test("a repo with none of the user's commits shows its last commit as of the scan day", async () => {
  const folder = await gitRepo('others', [
    { ...OLD_COMMIT, by: SAM },
    {
      subject: 'Add the new ferry timetable',
      authored: ONE_DAY_BACK,
      committed: ONE_DAY_BACK,
      by: SAM
    }
  ]);
  const items = await gitScanner.run(ctxFor(home, [folder], SCAN_DAY));
  const repo = items.find((i) => i.kind === 'repo');
  assert.equal(repo?.facts?.commits90d, 0);
  // git keeps whole seconds.
  assert.equal(repo?.at, new Date(Math.floor(TEN_DAYS_BACK.getTime() / 1000) * 1000).toISOString());
});

test('the files scanner lists no file born after the scan day, nor reads its text', async () => {
  const docs = join(home, 'Documents');
  mkdirSync(docs, { recursive: true });
  let cutoff = SCAN_DAY;
  for (const [name, text, when] of [
    ['old-ferry-notes.txt', 'Notes on the winter ferry and the old pier.', TEN_DAYS_BACK],
    ['new-ferry-notes.txt', 'Notes on the summer ferry and the new pier.', ONE_DAY_BACK]
  ] as const) {
    const path = join(docs, name);
    writeFileSync(path, text);
    // On APFS, setting the modified time earlier moves the creation time with it.
    utimesSync(path, when, when);
    if (process.platform !== 'darwin' && when === TEN_DAYS_BACK) {
      // utimes cannot change creation time here. Put the cutoff between the actual births.
      await delay(30);
      cutoff = new Date();
      await delay(30);
    }
  }
  const items = await filesScanner.run(ctxFor(home, [docs], cutoff, { documents: true }));
  const read = JSON.stringify(items);
  assert.ok(items.some((i) => i.kind === 'file' && i.label === 'old-ferry-notes.txt'));
  assert.match(read, /winter ferry/);
  assert.doesNotMatch(read, /new-ferry|summer ferry/);
});

test('readIMessage with until returns no message after it, and holds the later row beside the cursor', async () => {
  mkdirSync(join(home, 'Library', 'Messages'), { recursive: true });
  execFileSync('/usr/bin/sqlite3', [join(home, 'Library', 'Messages', 'chat.db')], {
    input: `create table handle (ROWID integer primary key, id text);
create table chat (ROWID integer primary key, chat_identifier text, display_name text, style integer);
create table chat_message_join (chat_id integer, message_id integer);
create table message (ROWID integer primary key, guid text, date integer, is_from_me integer, text text, attributedBody blob,
  handle_id integer, associated_message_type integer default 0, item_type integer default 0, thread_originator_guid text);
insert into handle values (1, 'robin@example.com');
insert into chat values (1, 'robin@example.com', null, 45);
insert into message (ROWID, date, is_from_me, text, handle_id) values (1, ${appleNs(TEN_DAYS_BACK)}, 0, 'Shall we take the old ferry on Saturday morning?', 1);
insert into message (ROWID, date, is_from_me, text, handle_id) values (2, ${appleNs(ONE_DAY_BACK)}, 0, 'The new ferry leaves at nine from the far pier', 1);
insert into chat_message_join values (1, 1), (1, 2);`
  });
  const r = await readIMessage(home, { until: SCAN_DAY });
  assert.ok(r.ok);
  assert.deepEqual(
    r.messages.map((m) => m.id),
    ['imessage:1']
  );
  assert.equal(r.last, 2);
  assert.deepEqual(
    r.held.map((h) => h.row),
    [2]
  );
  assert.deepEqual(await messageBodies(home), ['Shall we take the old ferry on Saturday morning?']);
});

/** The message bodies the messages scanner makes from a home's chat stores, at the scan day. */
async function messageBodies(at: string): Promise<(string | undefined)[]> {
  const items = await messagesScanner.run(ctxFor(at, [], SCAN_DAY, { messages: true }));
  return items.filter((i) => i.kind === 'message').map((i) => i.body);
}

test('readWhatsApp with until returns no message after it, holds the later row, and the scanner keeps to the scan day', async () => {
  const own = tempHome();
  try {
    const db = join(own.home, WHATSAPP_DB);
    mkdirSync(dirname(db), { recursive: true });
    execFileSync('/usr/bin/sqlite3', [db], {
      input: `create table ZWACHATSESSION (Z_PK integer primary key, ZCONTACTJID text, ZPARTNERNAME text, ZSESSIONTYPE integer);
create table ZWAGROUPMEMBER (Z_PK integer primary key, ZCONTACTNAME text);
create table ZWAMESSAGE (Z_PK integer primary key, ZMESSAGEDATE real, ZISFROMME integer, ZTEXT text, ZPUSHNAME text,
  ZCHATSESSION integer, ZGROUPMEMBER integer, ZMESSAGETYPE integer);
insert into ZWACHATSESSION values (1, '15550100100@s.whatsapp.net', 'Robin Fictional', 0);
insert into ZWAMESSAGE values (1, ${appleSeconds(TEN_DAYS_BACK)}, 0, 'Bring the old ferry tickets on Saturday', null, 1, null, 0);
insert into ZWAMESSAGE values (2, ${appleSeconds(ONE_DAY_BACK)}, 0, 'The new ferry is full on Sunday morning', null, 1, null, 0);`
    });
    const r = await readWhatsApp(own.home, { until: SCAN_DAY });
    assert.ok(r.ok);
    assert.deepEqual(
      r.messages.map((m) => m.id),
      ['whatsapp:1']
    );
    assert.equal(r.last, 2);
    assert.deepEqual(
      r.held.map((h) => h.row),
      [2]
    );
    assert.deepEqual(await messageBodies(own.home), ['Bring the old ferry tickets on Saturday']);
  } finally {
    own.cleanup();
  }
});

/** An alert as Notification Center stores it: a plist, here in XML, as hex for SQL. */
function alertPlist(title: string, body: string): string {
  const xml =
    '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>req</key><dict>' +
    `<key>titl</key><string>${title}</string><key>body</key><string>${body}</string>` +
    '</dict></dict></plist>';
  return Buffer.from(xml).toString('hex');
}

test('readAlerts with until returns no alert after it, holds the later row, and the scanner keeps to the scan day', async () => {
  const own = tempHome();
  try {
    const db = join(own.home, NOTIFICATIONS_DB);
    mkdirSync(dirname(db), { recursive: true });
    execFileSync('/usr/bin/sqlite3', [db], {
      input: `create table app (app_id integer primary key, identifier text);
create table record (rec_id integer primary key, app_id integer, delivered_date real, data blob);
insert into app values (1, 'com.tinyspeck.slackmacgap');
insert into record values (1, 1, ${appleSeconds(TEN_DAYS_BACK)}, X'${alertPlist('Robin Fictional', 'The old ferry leaves at noon from the pier')}');
insert into record values (2, 1, ${appleSeconds(ONE_DAY_BACK)}, X'${alertPlist('Robin Fictional', 'The new ferry leaves at nine from the far pier')}');`
    });
    const r = await readAlerts(own.home, { until: SCAN_DAY });
    assert.ok(r.ok);
    assert.deepEqual(
      r.messages.map((m) => m.id),
      ['alert:1']
    );
    assert.equal(r.last, 2);
    assert.deepEqual(
      r.held.map((h) => h.row),
      [2]
    );
    assert.deepEqual(await messageBodies(own.home), ['The old ferry leaves at noon from the pier']);
  } finally {
    own.cleanup();
  }
});

test('runScan hands given messages to the messages scanner, which reads no database and keeps to the scan day', async () => {
  // A home of its own whose chat database holds a message the scan must not see.
  const own = tempHome();
  try {
    mkdirSync(join(own.home, 'Library', 'Messages'), { recursive: true });
    execFileSync('/usr/bin/sqlite3', [join(own.home, 'Library', 'Messages', 'chat.db')], {
      input: `create table handle (ROWID integer primary key, id text);
create table chat (ROWID integer primary key, chat_identifier text, display_name text, style integer);
create table chat_message_join (chat_id integer, message_id integer);
create table message (ROWID integer primary key, guid text, date integer, is_from_me integer, text text, attributedBody blob,
  handle_id integer, associated_message_type integer default 0, item_type integer default 0, thread_originator_guid text);
insert into handle values (1, 'robin@example.com');
insert into chat values (1, 'robin@example.com', null, 45);
insert into message (ROWID, date, is_from_me, text, handle_id) values (1, ${appleNs(TEN_DAYS_BACK)}, 0, 'This line lives only in the chat database file', 1);
insert into chat_message_join values (1, 1);`
    });
    const msg = (id: string, at: Date, text: string): Msg => ({
      app: 'Messages',
      id,
      at: at.toISOString(),
      fromMe: true,
      conversation: 'robin@example.com',
      group: false,
      text
    });
    const items: RawItem[] = await runScan(
      {
        sources: { messages: true },
        folders: [],
        deep: {
          documents: false,
          searches: false,
          aiPrompts: false,
          fullDisk: false,
          messages: true
        }
      },
      () => {},
      {
        home: own.home,
        now: SCAN_DAY,
        messages: [
          msg('imessage:7', TEN_DAYS_BACK, 'Given by the app from what its log already holds'),
          msg('imessage:8', ONE_DAY_BACK, 'Dated after the scan day, so it stays out of it')
        ]
      }
    );
    const bodies = items.filter((i) => i.kind === 'message').map((i) => i.body);
    assert.deepEqual(bodies, ['Given by the app from what its log already holds']);
    assert.equal(items.find((i) => i.kind === 'messaging-app')?.facts?.messages, 1);
  } finally {
    own.cleanup();
  }
});
