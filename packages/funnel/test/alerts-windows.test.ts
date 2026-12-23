// Chat app alerts on Windows, read from Windows' notification store. The platform is swapped for
// one that says Windows, so the Windows branch runs on every system, and its query and process
// runners are wrapped to record what they were asked to open and start. Every person, channel and
// message here is invented (hard rule 7).
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, mock, test } from 'node:test';
import * as platform from '@uuli/platform';
import { ctxFor, tempHome } from './helpers.ts';

/** Every database the reader queried, and every program it started. */
const opened: string[] = [];
const started: string[] = [];

mock.module('@uuli/platform', {
  exports: {
    ...platform,
    os: 'win32',
    available: (id: platform.FeatureId, o: platform.Os = 'win32') => platform.available(id, o),
    queryRows: (path: string, ...rest: [string, platform.QueryOptions?]) => {
      opened.push(path);
      return platform.queryRows(path, ...rest);
    },
    run: (file: string, ...rest: [string[], platform.RunOptions?]) => {
      started.push(file);
      return platform.run(file, ...rest);
    }
  }
});
const {
  ALERT_APPS,
  WINDOWS_ALERT_APPS,
  WINDOWS_NOTIFICATIONS_DB,
  alertMessage,
  loadContacts,
  readAlerts,
  readIMessage,
  readWhatsApp,
  toastLines,
  windowsAlertCursor,
  IMESSAGE_DB,
  WHATSAPP_DB
} = await import('../src/messages/read.ts');
const { messagesScanner } = await import('../src/scanners/messages.ts');
const { ScanSkipped } = await import('../src/types.ts');

const { home, cleanup } = tempHome();
const live = join(home, WINDOWS_NOTIFICATIONS_DB);

// Times as .NET's DateTime.ToFileTimeUtc() gave them for these instants (2026-11-23), so the
// reader's conversion is checked against Windows' own, not against a copy of its arithmetic.
const AT_20TH_0930 = 134396406000000000n; // 2026-11-20T09:30:00.000Z
const AT_21ST_1805 = 134397579302500000n; // 2026-11-21T18:05:30.250Z

const SLACK = 'com.tinyspeck.slackdesktop_8yrtsj140pw4g!Slack';
const TEAMS = 'MSTeams_8wekyb3d8bbwe!MSTeams';
const DISCORD = 'com.squirrel.Discord.Discord';
const MAIL = 'microsoft.windowscommunicationsapps_8wekyb3d8bbwe!microsoft.windowslive.mail';

/**
 * The store as Windows keeps it (the two tables' real columns), written through a connection
 * held open with automatic checkpoints off, so every row lives only in the -wal file, as the
 * newest toasts do while the notification service runs.
 */
const store = (() => {
  mkdirSync(join(live, '..'), { recursive: true });
  const db = new DatabaseSync(live);
  db.exec(`pragma journal_mode = wal; pragma wal_autocheckpoint = 0;
    create table [NotificationHandler] ([RecordId] INTEGER PRIMARY KEY, [PrimaryId] TEXT NOT NULL COLLATE NOCASE,
      [WNSId] TEXT COLLATE NOCASE, [HandlerType] TEXT, [WNFEventName] INT64, [SystemDataPropertySet] BLOB,
      [CreatedTime] DATETIME, [ModifiedTime] DATETIME, [ParentId] TEXT COLLATE NOCASE, [ContainerSid] TEXT COLLATE NOCASE);
    create table [Notification] ([Order] INTEGER NOT NULL PRIMARY KEY, [Id] INTEGER NOT NULL,
      [HandlerId] INTEGER REFERENCES [NotificationHandler]([RecordId]), [ActivityId] GUID, [Type] TEXT NOT NULL,
      [Payload] BLOB, [Tag] TEXT, [Group] TEXT, [ExpiryTime] INT64, [ArrivalTime] INT64, [DataVersion] INT64 DEFAULT '0',
      [PayloadType] TEXT NOT NULL, [BootId] INT64 DEFAULT '0', [ExpiresOnReboot] BOOLEAN DEFAULT 'FALSE', UNIQUE([Id]) ON CONFLICT REPLACE);
    create table [Metadata] ([Key] TEXT, [Value] INT64);`);
  const handlers = [SLACK, TEAMS, DISCORD, MAIL];
  handlers.forEach((id, i) =>
    db.prepare('insert into NotificationHandler (RecordId, PrimaryId) values (?, ?)').run(i + 1, id)
  );
  const toast = (id: number, handler: string, type: string, xml: string, at: bigint) =>
    db
      .prepare(
        `insert into Notification ([Order], Id, HandlerId, Type, Payload, ArrivalTime, PayloadType, Tag)
         values (?, ?, ?, ?, ?, ?, 'xml', 'secret-tag')`
      )
      .run(id - 100, id, handlers.indexOf(handler) + 1, type, Buffer.from(xml, 'utf8'), at);
  toast(
    101,
    SLACK,
    'toast',
    `<toast launch="slack://channel?id=C0FICTION"><visual><binding template="ToastGeneric">
       <text>#garden-club</text><text>Rosa Vey: Seed swap moved to Saturday &amp; bring labels</text>
       <text placement="attribution">via Slack</text></binding></visual>
       <actions><action content="Reply" arguments="reply:C0FICTION"/></actions></toast>`,
    AT_20TH_0930
  );
  toast(
    102,
    TEAMS,
    'toast',
    `<toast><visual><binding template="ToastGeneric"><text hint-style="title">Ilan Brook</text>
       <text>Can you send the draft by Friday?</text><text>The one with the maps</text>
       <image placement="appLogoOverride" src="file:///C:/Users/fictional/avatar.png"/></binding></visual></toast>`,
    AT_21ST_1805
  );
  toast(
    103,
    MAIL,
    'toast',
    `<toast><visual><binding template="ToastGeneric"><text>Bank</text><text>Your statement</text></binding></visual></toast>`,
    AT_21ST_1805
  );
  // A Slack tile that carries text: not a toast, so never read.
  toast(
    104,
    SLACK,
    'tile',
    `<tile><visual><binding template="TileWide"><text>#garden-club</text><text>Compost day is cancelled</text></binding></visual></tile>`,
    AT_21ST_1805
  );
  toast(
    105,
    DISCORD,
    'toast',
    `<toast><visual><binding template="ToastGeneric"><text>Only a title</text></binding></visual></toast>`,
    AT_21ST_1805
  );
  db.exec("insert into Metadata values ('CurrentNotificationId', 105)");
  return db;
})();

after(() => {
  store.close();
  cleanup();
});

const SLACK_ALERT = {
  app: 'Slack',
  id: 'alert:101',
  at: '2026-11-20T09:30:00.000Z',
  fromMe: false,
  conversation: 'Slack:#garden-club',
  conversationName: '#garden-club',
  group: true,
  sender: '#garden-club',
  text: 'Rosa Vey: Seed swap moved to Saturday & bring labels'
};
const TEAMS_ALERT = {
  app: 'Teams',
  id: 'alert:102',
  at: '2026-11-21T18:05:30.250Z',
  fromMe: false,
  conversation: 'Teams:Ilan Brook',
  conversationName: 'Ilan Brook',
  group: false,
  sender: 'Ilan Brook',
  text: 'Can you send the draft by Friday? The one with the maps'
};

test('the fixture keeps its rows in the -wal file, beside a main file that holds none', () => {
  assert.ok(statSync(`${live}-wal`).size > 0);
});

test('on Windows, chat app toasts become messages: the first line the title, the rest the body', async () => {
  const r = await readAlerts(home);
  assert.deepEqual(r, { ok: true, messages: [SLACK_ALERT, TEAMS_ALERT], last: 105, held: [] });
});

test('the store is read from a copy, never opened where Windows keeps it', async () => {
  opened.length = 0;
  assert.equal((await readAlerts(home)).ok, true);
  assert.equal(await windowsAlertCursor(home), 105);
  assert.equal(opened.length, 2);
  for (const path of opened) assert.notEqual(path, live);
});

test('the cursor, the start time and the limit bound what is read', async () => {
  assert.deepEqual(await readAlerts(home, { after: 101 }), {
    ok: true,
    messages: [TEAMS_ALERT],
    last: 105,
    held: []
  });
  // The very instant the Slack toast arrived: it is read.
  assert.deepEqual(await readAlerts(home, { since: new Date(SLACK_ALERT.at) }), {
    ok: true,
    messages: [SLACK_ALERT, TEAMS_ALERT],
    last: 105,
    held: []
  });
  // A millisecond after the Slack toast arrived: only the later ones.
  const since = new Date(Date.UTC(2026, 10, 20, 9, 30, 0, 1));
  assert.deepEqual(await readAlerts(home, { since }), {
    ok: true,
    messages: [TEAMS_ALERT],
    last: 105,
    held: []
  });
  assert.deepEqual(await readAlerts(home, { limit: 1 }), {
    ok: true,
    messages: [SLACK_ALERT],
    last: 101,
    held: []
  });
});

test('the cursor is the newest id in the store, and 0 where there is no store', async () => {
  assert.equal(await windowsAlertCursor(home), 105);
  const empty = tempHome();
  try {
    assert.equal(await windowsAlertCursor(empty.home), 0);
    assert.deepEqual(await readAlerts(empty.home), { ok: false, reason: 'missing' });
  } finally {
    empty.cleanup();
  }
});

test('a toast reads as its text lines: entities decoded, the attribution line left out', () => {
  assert.deepEqual(
    toastLines(
      `<toast><visual><binding template="ToastGeneric"><text>A &lt;b&gt; &quot;c&quot; &#233; &#x1F331;</text>` +
        `<text><![CDATA[Fish & chips <3]]></text><text/><text placement="attribution">via App</text>` +
        `</binding><binding template="ToastText02"><text>second binding</text></binding></visual></toast>`
    ),
    ['A <b> "c" é 🌱', 'Fish & chips <3', '']
  );
  assert.deepEqual(toastLines('<badge value="1"/>'), []);
});

test('on Windows only the chat apps the Mac reads are read, each by the same name', () => {
  const macNames = new Set(Object.values(ALERT_APPS));
  for (const [id, name] of Object.entries(WINDOWS_ALERT_APPS))
    assert.ok(macNames.has(name), `${id} is named ${name}, which the Mac does not read`);
  assert.deepEqual(
    new Set(Object.values(WINDOWS_ALERT_APPS)),
    macNames,
    'every chat app the Mac reads has a Windows id'
  );
});

test('an alert is shaped the same on every system: a channel with a sender is a group', () => {
  const at = new Date('2026-11-20T09:30:00.000Z');
  const base = { id: 7, app: 'Slack', at };
  assert.deepEqual(
    alertMessage({ ...base, title: '#plots', subtitle: 'Rosa Vey', body: ' Water  the beds ' }),
    {
      app: 'Slack',
      id: 'alert:7',
      at: '2026-11-20T09:30:00.000Z',
      fromMe: false,
      conversation: 'Slack:#plots',
      conversationName: '#plots',
      group: true,
      sender: 'Rosa Vey',
      text: 'Water the beds'
    }
  );
  assert.deepEqual(alertMessage({ ...base, title: 'Rosa Vey', subtitle: '', body: 'hi' }), {
    app: 'Slack',
    id: 'alert:7',
    at: '2026-11-20T09:30:00.000Z',
    fromMe: false,
    conversation: 'Slack:Rosa Vey',
    conversationName: 'Rosa Vey',
    group: false,
    sender: 'Rosa Vey',
    text: 'hi'
  });
  // A workspace in the title: each channel and each sender inside it is its own conversation.
  const inChannel = alertMessage({
    ...base,
    title: 'Garden Club',
    subtitle: '#plots',
    body: 'Rosa: water the beds'
  });
  assert.equal(inChannel?.conversation, 'Slack:Garden Club:#plots');
  assert.equal(inChannel?.conversationName, '#plots (Garden Club)');
  assert.equal(inChannel?.sender, undefined, 'a channel is no sender: the author is in the body');
  assert.equal(inChannel?.group, true);
  const fromApp = alertMessage({ ...base, title: 'Garden Club', subtitle: 'Seedbot', body: 'hi' });
  assert.equal(fromApp?.conversation, 'Slack:Garden Club:Seedbot');
  assert.equal(fromApp?.sender, 'Seedbot');
  assert.equal(alertMessage({ ...base, title: 'x', subtitle: '', body: '  ' }), null);
});

test('on Windows Messages, WhatsApp and Contacts are never read, even where their files exist', async () => {
  // Files where the Mac keeps them, each a database the reader's query would succeed on.
  const fake = tempHome();
  try {
    for (const [path, sql] of [
      [
        IMESSAGE_DB,
        `create table message (ROWID integer primary key, date integer, is_from_me integer, text text, attributedBody blob,
           handle_id integer, thread_originator_guid text, guid text, associated_message_type integer, item_type integer);
         create table handle (ROWID integer primary key, id text);
         create table chat_message_join (chat_id integer, message_id integer);
         create table chat (ROWID integer primary key, chat_identifier text, display_name text, style integer);
         insert into message values (1, 0, 0, 'invented', null, 0, null, 'g', 0, 0);`
      ],
      [
        WHATSAPP_DB,
        `create table ZWAMESSAGE (Z_PK integer primary key, ZMESSAGEDATE real, ZISFROMME integer, ZTEXT text,
           ZPUSHNAME text, ZCHATSESSION integer, ZGROUPMEMBER integer, ZMESSAGETYPE integer);
         create table ZWACHATSESSION (Z_PK integer primary key, ZCONTACTJID text, ZPARTNERNAME text, ZSESSIONTYPE integer);
         create table ZWAGROUPMEMBER (Z_PK integer primary key, ZCONTACTNAME text);
         insert into ZWACHATSESSION values (1, 'x', 'y', 0);
         insert into ZWAMESSAGE values (1, 0, 0, 'invented', null, 1, null, 0);`
      ]
    ] as const) {
      mkdirSync(join(fake.home, path, '..'), { recursive: true });
      const db = new DatabaseSync(join(fake.home, path));
      db.exec(sql);
      db.close();
      assert.ok(existsSync(join(fake.home, path)));
    }
    mkdirSync(join(fake.home, 'Library/Application Support/AddressBook'), { recursive: true });
    opened.length = 0;
    started.length = 0;
    assert.deepEqual(await readIMessage(fake.home), { ok: false, reason: 'missing' });
    assert.deepEqual(await readWhatsApp(fake.home), { ok: false, reason: 'missing' });
    assert.equal((await loadContacts(fake.home)).size, 0);
    assert.deepEqual(opened, [], 'no database was queried');
    assert.deepEqual(started, [], 'no program was started');
  } finally {
    fake.cleanup();
  }
});

test('the messages scanner reads no alert unless the messages switch is on', async () => {
  opened.length = 0;
  const now = new Date('2026-11-22T12:00:00.000Z');
  await assert.rejects(
    messagesScanner.run(ctxFor(home, [], now, { messages: false })),
    (e: unknown) => e instanceof ScanSkipped && e.message === 'Messages is off'
  );
  assert.deepEqual(opened, [], 'nothing was read with the switch off');
  const items = await messagesScanner.run(ctxFor(home, [], now, { messages: true }));
  assert.deepEqual(
    items.filter((i) => i.kind === 'messaging-app').map((i) => i.label),
    ['Slack', 'Teams']
  );
});

test('on Windows the messages scanner says it reads chat app alerts on this computer, nothing more', () => {
  assert.equal(
    messagesScanner.reads,
    'Alerts from chat apps such as Slack, Teams and Discord: who you talk with, when, and what about. Understood on this computer.'
  );
});
