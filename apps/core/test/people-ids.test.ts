import '../../../packages/platform/test/mac-fixtures.ts';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';
import type { AccessChoice, MemoryWriter, Processor, RawItem, UuliEvent } from '@uuli/contract';
const { itemId } = await import('@uuli/funnel');
import { useEmbedder } from '@uuli/models';
import { emptyMemory, useThrowawayHome } from './home.ts';
import { claimFor, seedBeliefs } from './claims-seed.ts';
import { execFileSync } from 'node:child_process';
import type { Contact } from '@uuli/funnel';
import ts from 'typescript';
import { sameVector } from './fake-embed.ts';

const dir = useThrowawayHome('people-ids');
const home = join(dir, 'home');
process.env.UULI_SCAN_HOME = home;

const { memory } = await import('@uuli/memory');
const { runProcessors } = await import('../src/lib/server/processors/run.ts');
const { CARD, SAME_PERSON, people, personId } =
  await import('../src/lib/server/processors/people.ts');
const { projectItems } = await import('../src/lib/server/processors/items.ts');
const { projectThings } = await import('../src/lib/server/processors/things.ts');
const { PROCESSORS } = await import('../src/lib/server/processors/index.ts');
const { resetProcessor } = await import('../src/lib/server/processors/run.ts');
const { cardEvents, messagesSource, messageEvent, messageOf } =
  await import('../src/lib/server/sources/messages.ts');
const { readSource } = await import('../src/lib/server/sources/read.ts');
const { claimById, notRight } = await import('../src/lib/server/truth/bind.ts');
const { recall } = await import('../src/lib/server/recall/index.ts');
const { openGate } = await import('../src/lib/server/gate/index.ts');
const { RECALL_BUDGET } = await import('../src/lib/server/recall/budget.ts');
const { forget } = await import('../src/lib/server/forget.ts');
const { GET, POST } = await import('../src/routes/api/people/+server.ts');
const { GET: readShareNames } = await import('../src/routes/api/people/settings/+server.ts');
const { GET: readSources } = await import('../src/routes/api/forget/+server.ts');

// Every text lies along one axis: no rule is near it, and no model is loaded. A block below sets
// its own, as its file did. Each test starts on emptied gathered rows.
before(() =>
  useEmbedder(async (texts) => texts.map(() => Array.from({ length: 384 }, (_, i) => +(i === 5))))
);
after(() => useEmbedder(null));

beforeEach(async () => (await memory()).resetGathered());

const SEEN = '2026-11-20T09:00:00.000Z';

/** A one-to-one message from `sender` on `handle`, as the messages source logs it. */
function message(n: number, sender: string, handle: string, app?: string): UuliEvent {
  return {
    id: `messages:imessage:${n}`,
    at: `2026-11-1${n}T10:00:00.000Z`,
    seen: SEEN,
    source: 'messages',
    kind: 'message',
    handles: [handle],
    body: {
      sender,
      fromMe: false,
      group: false,
      conversation: handle,
      text: 'see you then',
      ...(app ? { app } : {})
    }
  };
}

/** A message `sender` wrote in a WhatsApp group, with no handle of their own. */
function inGroup(n: number, sender: string, group: string): UuliEvent {
  return {
    ...message(n, sender, group, 'WhatsApp'),
    id: `messages:whatsapp:${n}`,
    body: { sender, fromMe: false, group: true, conversation: group, app: 'WhatsApp', text: 'hi' }
  };
}

/** The user's yes that the people with these ids are one. */
const samePerson = (things: string[]): UuliEvent => ({
  id: `you:same:${things.join(',')}`,
  at: SEEN,
  seen: SEEN,
  source: 'you',
  kind: SAME_PERSON,
  handles: [],
  body: { things }
});

const ANA_PHONE = '+15035551234';
const ANA_WHATSAPP = '15035551234@s.whatsapp.net';
const GROUP_A = '120363041234567890@g.us';
const GROUP_B = '120363049876543210@g.us';

/** A repo and a document that share one word, which is enough for the scan to make it a thing. */
function scanned(word: string): UuliEvent[] {
  const items: RawItem[] = [
    {
      source: 'git',
      kind: 'repo',
      key: `~/code/${word}`,
      label: word,
      text: 'A repo',
      weight: 10,
      tokens: [word]
    },
    {
      source: 'files',
      kind: 'file',
      key: `~/Documents/${word}.pages`,
      label: `${word}.pages`,
      text: 'A document',
      weight: 1,
      tokens: [word]
    }
  ];
  return items.map((item) => ({
    id: `${item.source}:${itemId(item)}@${SEEN}`,
    at: SEEN,
    seen: SEEN,
    source: item.source,
    kind: 'item',
    handles: [itemId(item), item.key],
    body: { itemId: itemId(item), item: { ...item } }
  }));
}

const entities = async () =>
  (await (await memory()).nodes({ type: 'entity', includeHidden: true })).map((n) => ({
    id: n.id,
    by: n.facts.by,
    handles: n.facts.handles
  }));

/** The id of the person who goes by `handle`. */
async function idWith(handle: string): Promise<string> {
  const found = (await entities()).find(
    (n) => Array.isArray(n.handles) && n.handles.includes(handle)
  );
  assert.ok(found, `no person goes by ${handle}`);
  return found.id;
}

const PERSON_ID = /^e:p-[0-9a-f]{12}$/;

test('a known group sender keeps one person across group chats and their direct conversation', async () => {
  const mem = await memory();
  const events = [GROUP_A, GROUP_B].map((conversation, i) =>
    messageEvent(
      {
        app: 'Messages',
        id: `imessage:${i + 2}`,
        at: SEEN,
        fromMe: false,
        group: true,
        conversation,
        sender: 'Ana Ruiz',
        senderHandle: ANA_PHONE,
        text: 'See you there'
      },
      SEEN
    )
  );
  assert.equal(messageOf(events[0])?.senderHandle, ANA_PHONE);
  await mem.appendEvents([...events, message(1, 'Ana Ruiz', ANA_WHATSAPP, 'WhatsApp')]);
  await runProcessors([people], { now: new Date(SEEN) });
  assert.equal((await entities()).length, 1);
  assert.equal(await idWith(ANA_PHONE), await idWith(ANA_WHATSAPP));
});

test('two people with one name and different handles stay two people, and neither id shows a handle', async () => {
  const m = await memory();
  await m.appendEvents([message(1, 'Sam', '+15035550101'), message(2, 'Sam', 'sam@a.example')]);
  await runProcessors([people], { now: new Date(SEEN) });

  const found = await entities();
  assert.equal(found.length, 2);
  assert.deepEqual(found.map((n) => n.handles).sort(), [['+15035550101'], ['sam@a.example']]);
  for (const n of found) {
    assert.equal(n.by, 'uuli.people');
    assert.match(n.id, PERSON_ID);
  }
});

test('people a name-keyed processor wrote are built again from the log with handle ids', async () => {
  const m = await memory();
  await m.appendEvents([message(1, 'Sam', '+15035550101'), message(2, 'Sam', 'sam@a.example')]);
  // The people processor as it was before ids came from handles: the writer names the id.
  const nameKeyed: Processor = {
    ...people,
    version: 1,
    async apply(e: UuliEvent, w: MemoryWriter) {
      const name = String(e.body.sender);
      const [handle] = e.handles;
      if (await w.thingByHandle(handle)) return;
      await w.thing({
        kind: 'person',
        name,
        aliases: [name],
        handles: [handle],
        firstSeen: e.at,
        lastSeen: e.at
      });
    }
  };
  await runProcessors([nameKeyed], { now: new Date(SEEN) });
  assert.deepEqual(
    (await entities()).map((n) => n.id),
    ['e:sam']
  );

  await runProcessors([people], { now: new Date(SEEN) });
  const found = await entities();
  assert.equal(found.length, 2);
  for (const n of found) assert.match(n.id, PERSON_ID);
});

const names = async () =>
  (await (await memory()).nodes({ type: 'entity', includeHidden: true })).map((n) => ({
    name: n.label,
    aliases: n.facts.aliases
  }));

test("a person's name follows the name their own messages now carry", async () => {
  const m = await memory();
  await m.appendEvents([message(1, 'Sam', '+15035550101'), message(2, 'Sam Park', '+15035550101')]);
  await runProcessors([people], { now: new Date(SEEN) });

  assert.deepEqual(await names(), [{ name: 'Sam Park', aliases: ['Sam', 'Sam Park'] }]);
});

test('an older message read later carries the name as it is now, so it names them', async () => {
  const m = await memory();
  await m.appendEvents([message(3, 'Sam', '+15035550101'), message(2, 'Sam Park', '+15035550101')]);
  await runProcessors([people], { now: new Date(SEEN) });

  assert.deepEqual(await names(), [{ name: 'Sam Park', aliases: ['Sam', 'Sam Park'] }]);
});

test("a Contacts name from Messages is never replaced by another app's name", async () => {
  const m = await memory();
  await m.appendEvents([
    message(1, 'Ana', ANA_WHATSAPP, 'WhatsApp'),
    message(2, 'Ana Ruiz', ANA_PHONE, 'Messages'),
    message(3, 'Annie', ANA_WHATSAPP, 'WhatsApp')
  ]);
  await runProcessors([people], { now: new Date(SEEN) });

  assert.deepEqual(await names(), [{ name: 'Ana Ruiz', aliases: ['Ana', 'Ana Ruiz', 'Annie'] }]);
});

test('a merge keeps the Contacts name when only the person seen later holds one', async () => {
  const m = await memory();
  await m.appendEvents([
    message(1, 'Ana', ANA_WHATSAPP, 'WhatsApp'),
    message(2, 'Ana Ruiz', 'ana@example.com', 'Messages'),
    {
      id: 'messages:card:c1',
      at: SEEN,
      seen: SEEN,
      source: 'messages',
      kind: CARD,
      handles: ['email:ana@example.com', 'phone:5035551234'],
      body: {}
    }
  ]);
  await runProcessors([people], { now: new Date(SEEN) });

  assert.deepEqual(await names(), [{ name: 'Ana Ruiz', aliases: ['Ana', 'Ana Ruiz'] }]);
});

test("a Same person yes that names a name's old id goes to the one person in a group who had it", async () => {
  const m = await memory();
  await m.appendEvents([inGroup(1, 'Sam', GROUP_A), message(2, 'Sam Lee', '+15035550101')]);
  await runProcessors([people], { now: new Date(SEEN) });
  const phone = await idWith('+15035550101');

  await m.appendEvents([samePerson([personId('Sam'), phone])]);
  await runProcessors([people], { now: new Date(SEEN) });

  const found = await entities();
  assert.equal(found.length, 1);
  assert.deepEqual(found[0].handles, [`${GROUP_A}/Sam`, '+15035550101']);
});

test("a Same person yes that names an old id two groups' people had links no one and logs the count", async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const m = await memory();
  await m.appendEvents([
    inGroup(1, 'Sam', GROUP_A),
    inGroup(2, 'Sam', GROUP_B),
    message(3, 'Sam Lee', '+15035550101')
  ]);
  await runProcessors([people], { now: new Date(SEEN) });
  const phone = await idWith('+15035550101');

  await m.appendEvents([samePerson([personId('Sam'), phone])]);
  await runProcessors([people], { now: new Date(SEEN) });

  assert.equal((await entities()).length, 3);
  assert.deepEqual(
    warn.mock.calls.map((c) => c.arguments[0]),
    ['uuli: a Same person yes names 2 people by one name; they stay apart']
  );
});

test('the name a person shows in a group never renames them', async () => {
  const m = await memory();
  const group = 'chat123456789';
  await m.appendEvents([
    message(1, 'Sam Park', '+15035550101'),
    {
      ...message(2, 'Sammy', '+15035550101'),
      id: 'messages:imessage:group:2',
      handles: [group, '+15035550101'],
      body: { sender: 'Sammy', fromMe: false, group: true, conversation: group, text: 'on my way' }
    }
  ]);
  await runProcessors([people], { now: new Date(SEEN) });

  assert.deepEqual(await names(), [{ name: 'Sam Park', aliases: ['Sam Park', 'Sammy'] }]);
});

test('a scanned word that is a person name makes no thing beside the people of that name', async () => {
  const m = await memory();
  await m.appendEvents([
    message(1, 'Maya', '+15035550102'),
    message(2, 'Maya', 'maya@a.example'),
    ...scanned('maya')
  ]);
  await runProcessors([people], { now: new Date(SEEN) });
  const { visible } = await projectItems({ now: new Date(SEEN) });
  await projectThings(
    visible.map((item) => ({ id: itemId(item), item })),
    '/tmp/x/someone'
  );

  const found = await entities();
  assert.equal(await m.node('e:maya'), null);
  assert.equal(found.length, 2);
  for (const n of found) assert.match(n.id, PERSON_ID);
});

test('the names switch reads back as saved with no Photos library', async () => {
  type Route = Parameters<typeof POST>[0];
  const mem = await memory();
  const before = await mem.getSetting('people');
  const request = new Request('http://127.0.0.1/api/people', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ shareNames: true })
  });
  try {
    assert.equal((await POST({ request } as Route)).status, 200);
    const read = (await (await GET()).json()) as { access: string; shareNames: boolean };
    // A sandbox has no Photos library, the state Settings' switch must still read in.
    assert.notEqual(read.access, 'ok');
    assert.equal(read.shareNames, true);
  } finally {
    if (before === null) await mem.db.query(`delete from settings where key = 'people'`);
    else await mem.setSetting('people', before);
  }
});

test("Settings reads the names switch alone, on and off, as the People page's POST saved it", async () => {
  type Route = Parameters<typeof POST>[0];
  const mem = await memory();
  const before = await mem.getSetting('people');
  const save = (shareNames: boolean) =>
    POST({
      request: new Request('http://127.0.0.1/api/people', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ shareNames })
      })
    } as Route);
  try {
    await mem.db.query(`delete from settings where key = 'people'`);
    assert.deepEqual(await (await readShareNames()).json(), { shareNames: true });
    const { nameSpeaker } = await import('../src/lib/server/people.ts');
    assert.equal((await nameSpeaker())('River Vale'), 'River Vale');
    for (const on of [false, true, false]) {
      assert.equal((await save(on)).status, 200);
      // A sandbox has no Photos library, so this also reads with none.
      assert.deepEqual(await (await readShareNames()).json(), { shareNames: on });
      assert.equal((await nameSpeaker())('River Vale'), on ? 'River Vale' : undefined);
    }
  } finally {
    if (before === null) await mem.db.query(`delete from settings where key = 'people'`);
    else await mem.setSetting('people', before);
  }
});

test('presses on the People page at once all stay, and more than one person can be "me"', async () => {
  type Route = Parameters<typeof POST>[0];
  const mem = await memory();
  const before = await mem.getSetting('people');
  const save = (body: object) =>
    POST({
      request: new Request('http://127.0.0.1/api/people', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body)
      })
    } as Route);
  try {
    await mem.setSetting('people', { about: {}, shareNames: false });
    const answers = await Promise.all([
      save({ id: 'p-me-1', relationship: 'me' }),
      save({ id: 'p-me-2', relationship: 'me' }),
      save({ id: 'p-dana', relationship: 'friend' }),
      save({ id: 'p-dana', note: 'Pottery on Tuesdays' })
    ]);
    for (const r of answers) assert.equal(r.status, 200);
    const saved = await mem.getSetting<{ about: Record<string, unknown> }>('people');
    assert.deepEqual(saved?.about, {
      'p-me-1': { relationship: 'me' },
      'p-me-2': { relationship: 'me' },
      'p-dana': { relationship: 'friend', note: 'Pottery on Tuesdays' }
    });
  } finally {
    if (before === null) await mem.db.query(`delete from settings where key = 'people'`);
    else await mem.setSetting('people', before);
  }
});

test('the names switch route imports only the saved switch, so Settings never reads Photos or opens the namer', () => {
  const path = new URL('../src/routes/api/people/settings/+server.ts', import.meta.url);
  const file = ts.createSourceFile(
    'x.ts',
    readFileSync(path, 'utf8'),
    ts.ScriptTarget.Latest,
    true
  );
  const imports: Record<string, string[]> = {};
  let dynamic = 0;
  const visit = (n: ts.Node) => {
    if (ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier)) {
      const bound = n.importClause?.namedBindings;
      imports[n.moduleSpecifier.text] =
        bound && ts.isNamedImports(bound) ? bound.elements.map((e) => e.name.text) : ['*'];
    }
    if (ts.isCallExpression(n) && n.expression.kind === ts.SyntaxKind.ImportKeyword) dynamic++;
    ts.forEachChild(n, visit);
  };
  visit(file);
  assert.deepEqual(imports, {
    '@sveltejs/kit': ['json'],
    '#lib/server/people.ts': ['peopleSettings']
  });
  assert.equal(dynamic, 0);
});

describe('a group chat names no one', () => {
  // A group chat names no one, so two people writing in one group stay two people. A WhatsApp
  // group's id has an address's shape, so only the group check keeps it from tying them together.
  // Memory is a temp folder and the names are made up.
  before(emptyMemory);

  const NOW = new Date('2026-11-20T12:00:00.000Z');
  const GROUP = '120363041234567890@g.us';
  const OTHER_GROUP = '120363049876543210@g.us';

  /** A message someone sent in a WhatsApp group, as the messages source logs it. */
  function inGroup(n: number, sender: string, group = GROUP): UuliEvent {
    return {
      id: `messages:whatsapp:${n}`,
      at: new Date(NOW.getTime() - (10 - n) * 60_000).toISOString(),
      seen: NOW.toISOString(),
      source: 'messages',
      kind: 'message',
      handles: [group],
      body: {
        text: 'see you at the kiln',
        conversation: group,
        fromMe: false,
        app: 'WhatsApp',
        group: true,
        sender
      }
    };
  }

  /** A one-to-one iMessage from `sender` on their own phone number. */
  function direct(n: number, sender: string, phone: string): UuliEvent {
    const message = inGroup(n, sender);
    return {
      ...message,
      id: `messages:imessage:${n}`,
      handles: [phone],
      body: { ...message.body, conversation: phone, app: 'Messages', group: false }
    };
  }

  /** The id of the person who goes by `handle`. */
  async function idWith(handle: string): Promise<string> {
    const found = (await (await memory()).nodes({ type: 'entity', includeHidden: true })).find(
      (n) => Array.isArray(n.facts.handles) && n.facts.handles.includes(handle)
    );
    assert.ok(found, `no person goes by ${handle}`);
    return found.id;
  }

  type Route = Parameters<typeof POST>[0];

  /** The user's "No" to "Same person?" for these two ids, through the people route. */
  async function sayNo(same: [string, string]): Promise<void> {
    const request = new Request('http://127.0.0.1/api/people', {
      method: 'POST',
      body: JSON.stringify({ same, answer: 'no' })
    });
    assert.equal((await POST({ request } as Route)).status, 200);
  }

  /** The "Same person?" pairs the people route asks about, each as its two ids sorted. */
  async function samePairs(): Promise<string[][]> {
    const { same } = (await (await GET()).json()) as {
      same: { a: { id: string }; b: { id: string } }[];
    };
    return same.map(({ a, b }) => [a.id, b.id].sort());
  }

  test('two people writing in one WhatsApp group stay two people with no key from the group', async () => {
    // Each keeps only the id their name alone once gave them, for an old "Same person" yes.
    const mem = await memory();
    await mem.appendEvents([inGroup(1, 'Bea Lund'), inGroup(2, 'Cal Ortiz')]);
    await runProcessors(PROCESSORS, { now: NOW });

    const people = (await mem.nodes({ type: 'entity', includeHidden: true }))
      .filter((n) => n.facts.kind === 'person')
      .map((n) => ({ name: n.label, keys: n.facts.keys }))
      .sort((a, b) => (a.name < b.name ? -1 : 1));
    assert.deepEqual(people, [
      { name: 'Bea Lund', keys: [personId('Bea Lund')] },
      { name: 'Cal Ortiz', keys: [personId('Cal Ortiz')] }
    ]);
  });

  test('two people named Sam in two groups, with no handle of their own, stay two people', async () => {
    const mem = await memory();
    // The first Sam writes twice in her group, so she is still one person there.
    await mem.appendEvents([inGroup(3, 'Sam'), inGroup(4, 'Sam', OTHER_GROUP), inGroup(5, 'Sam')]);
    await runProcessors(PROCESSORS, { now: NOW });

    const sams = (await mem.nodes({ type: 'entity', includeHidden: true })).filter(
      (n) => n.facts.kind === 'person' && n.label === 'Sam'
    );
    assert.equal(sams.length, 2);
    assert.notEqual(sams[0].id, sams[1].id);
  });

  test('a No given to the id a name alone once gave still holds for the one person in a group who kept it', async () => {
    const mem = await memory();
    await mem.resetGathered();
    await mem.appendEvents([inGroup(6, 'Ivo Brandt'), direct(7, 'Ivo Brandt', '+15035550111')]);
    await runProcessors(PROCESSORS, { now: NOW });
    // The No was stored before a group's people were scoped to it, on the id the name alone gave.
    await sayNo([personId('Ivo Brandt'), await idWith('+15035550111')]);

    assert.deepEqual(await samePairs(), []);
  });

  test('a No given to the id a name alone once gave holds for each person in a group who kept it', async () => {
    const mem = await memory();
    await mem.resetGathered();
    await mem.appendEvents([
      inGroup(6, 'Noor Haddad'),
      inGroup(7, 'Noor Haddad', OTHER_GROUP),
      direct(8, 'Noor Haddad', '+15035550112')
    ]);
    await runProcessors(PROCESSORS, { now: NOW });
    await sayNo([personId('Noor Haddad'), await idWith('+15035550112')]);

    // Neither group's Noor is asked about against the phone; the two groups' Noors still are.
    const groups = [
      await idWith(`${GROUP}/Noor Haddad`),
      await idWith(`${OTHER_GROUP}/Noor Haddad`)
    ];
    assert.deepEqual(await samePairs(), [groups.sort()]);
  });
});

describe('one person across Messages, WhatsApp and Contacts', () => {
  // One person across Messages, WhatsApp and Contacts: a phone and its WhatsApp chat are one person,
  // a Contacts card joins a phone and an address, a shared name merges only on the user's yes, a yes
  // can be undone, and a replay gives the same people. Memory is a temp folder. Most events are
  // written here; the tests of a changed Contacts card read a made-up Messages and Contacts database
  // in a temp home. Names are made up.
  before(emptyMemory);
  before(() => useEmbedder(sameVector));

  const NOW = new Date('2026-11-20T12:00:00.000Z');
  let next = 0;

  /** A message someone sent the user, as the messages source logs it. */
  function message(sender: string, conversation: string, app = 'Messages'): UuliEvent {
    next += 1;
    return {
      id: `messages:${app === 'WhatsApp' ? 'whatsapp' : 'imessage'}:${next}`,
      at: new Date(NOW.getTime() - (100 - next) * 60_000).toISOString(),
      seen: NOW.toISOString(),
      source: 'messages',
      kind: 'message',
      handles: [conversation],
      body: { text: 'see you then', conversation, fromMe: false, app, group: false, sender }
    };
  }

  /** Ana on iMessage by phone, on WhatsApp, and by email, and the Contacts card that joins them. */
  const ANA: UuliEvent[] = [
    message('Ana Ruiz', '+1 503 555 1234'),
    message('Ana', '15035551234@s.whatsapp.net', 'WhatsApp'),
    message('Ana Ruiz', 'ana@example.com'),
    {
      id: 'messages:card:0a1b2c3d4e5f',
      at: NOW.toISOString(),
      seen: NOW.toISOString(),
      source: 'messages',
      kind: CARD,
      handles: ['email:ana@example.com', 'phone:5035551234'],
      body: {}
    }
  ];

  const run = () => runProcessors(PROCESSORS, { now: NOW });

  async function persons() {
    const nodes = await (await memory()).nodes({ type: 'entity', includeHidden: true });
    return nodes
      .filter((n) => n.facts.kind === 'person')
      .map((n) => ({ id: n.id, name: n.label, handles: n.facts.handles, keys: n.facts.keys }))
      .sort((a, b) => (a.id < b.id ? -1 : 1));
  }

  const named = async (name: string) => (await persons()).filter((p) => p.name === name);

  type Route = Parameters<typeof POST>[0];
  const ask = async (body: unknown) => {
    const request = new Request('http://127.0.0.1/api/people', {
      method: 'POST',
      body: JSON.stringify(body)
    });
    const r = await POST({ request } as Route);
    return { status: r.status, body: (await r.json()) as { event?: string | null } };
  };

  const samePairs = async () =>
    ((await (await GET()).json()) as { same: { a: { id: string }; b: { id: string } }[] }).same;

  const sameEvents = async () =>
    (await (await memory()).events({ sources: ['you'], kinds: ['same-person'] })).map((e) => e.id);

  /** Two people called Sam Lee on different phones, then the user's yes. Answers the yes's id. */
  async function samLeeMerged(): Promise<string> {
    await (
      await memory()
    ).appendEvents([message('Sam Lee', '+1 503 555 0101'), message('Sam Lee', '+1 503 555 0202')]);
    await run();
    const [pair] = await samePairs();
    const yes = await ask({ same: [pair.a.id, pair.b.id], answer: 'yes' });
    assert.equal(typeof yes.body.event, 'string');
    return String(yes.body.event);
  }

  test('one person across iMessage and WhatsApp by phone, and across phone and email by a Contacts card', async () => {
    await (await memory()).appendEvents(ANA);
    await run();

    const found = await persons();
    assert.equal(found.length, 1);
    assert.deepEqual([...(found[0].keys as string[])].sort(), [
      'email:ana@example.com',
      'phone:5035551234'
    ]);
    assert.deepEqual(found[0].handles, [
      '+1 503 555 1234',
      '15035551234@s.whatsapp.net',
      'ana@example.com'
    ]);

    // A recall with no question always sends the people lines: hers counts all three chats, and
    // names her as the exit's gate does.
    const gate = await openGate('mcp:who_am_i');
    const r = await recall(
      { purpose: 'mcp:who_am_i', budget: RECALL_BUDGET.mcp },
      { gate, now: NOW }
    );
    const ana = gate.name('Ana Ruiz');
    const lines = r.evidence.map((e) => e.text).filter((t) => t.startsWith(`${ana}:`));
    assert.deepEqual(lines, [`${ana}: 3 messages in the last 90 days`]);
  });

  test('a read logs one card event for each Contacts card with two keys that names a chat it read or is linked already', () => {
    const contacts = new Map<string, Contact>([
      ['5035551234', { name: 'Ana Ruiz', card: 'c1' }],
      ['ana@example.com', { name: 'Ana Ruiz', card: 'c1' }],
      ['5035559876', { name: 'Theo Park', card: 'c2' }],
      ['theo@example.com', { name: 'Theo Park', card: 'c2' }],
      ['5035554444', { name: 'Lee Park', card: 'c4' }],
      ['lee@example.com', { name: 'Lee Park', card: 'c4' }],
      ['5035550000', { name: 'Kim Ho', card: 'c3' }]
    ]);
    const read = [message('Ana Ruiz', '+15035551234'), message('Kim Ho', '+15035550000')];
    const seen = NOW.toISOString();
    const cards = cardEvents(contacts, read, seen, new Set(['c4']));
    const event = { at: seen, seen, source: 'messages', kind: 'card', body: {} };
    assert.deepEqual(
      cards.map(({ id: _id, ...rest }) => rest),
      [
        { ...event, handles: ['email:ana@example.com', 'phone:5035551234'] },
        { ...event, handles: ['email:lee@example.com', 'phone:5035554444'] }
      ]
    );
    assert.match(cards[0].id, /^messages:card:c1:[0-9a-f]{12}$/);
    assert.match(cards[1].id, /^messages:card:c4:[0-9a-f]{12}$/);
  });

  test('a card read again as it was keeps its event id, in any row order, and one whose keys changed gets a new one', () => {
    const ana = (rows: [string, string][]) =>
      cardEvents(
        new Map(rows.map(([handle, card]) => [handle, { name: 'Ana Ruiz', card }])),
        [],
        NOW.toISOString(),
        new Set(['c1'])
      )[0].id;
    const first = ana([
      ['5035551234', 'c1'],
      ['ana@example.com', 'c1']
    ]);
    assert.equal(
      ana([
        ['ana@example.com', 'c1'],
        ['5035551234', 'c1']
      ]),
      first
    );
    assert.notEqual(
      ana([
        ['5035551234', 'c1'],
        ['ana@example.com', 'c1'],
        ['5035557777', 'c1']
      ]),
      first
    );
  });

  test('only the people processor reads card events, so a card never makes a moment', () => {
    assert.deepEqual(
      PROCESSORS.filter((p) => p.listens.includes(CARD)).map((p) => p.id),
      [people.id]
    );
  });

  test("a shared name alone never merges; the user's yes does, and a no hides the pair", async () => {
    await samLeeMerged();
    assert.equal((await named('Sam Lee')).length, 1);
    assert.deepEqual(await samePairs(), []);

    await (
      await memory()
    ).appendEvents([message('Kim Ho', '+1 503 555 0303'), message('Kim Ho', '+1 503 555 0404')]);
    await run();
    assert.equal((await named('Kim Ho')).length, 2);
    const [pair] = await samePairs();
    assert.equal((await ask({ same: [pair.b.id, pair.a.id], answer: 'no' })).status, 200);
    assert.equal((await named('Kim Ho')).length, 2);
    assert.deepEqual(await samePairs(), []);
  });

  test('a Same person yes can be undone, and only a Same person answer can be', async () => {
    const leeWrote = message('Lee Park', '+1 503 555 0505');
    await (await memory()).appendEvents([leeWrote]);
    const event = await samLeeMerged();
    const lee = await named('Lee Park');
    assert.equal(lee.length, 1);
    assert.equal((await named('Sam Lee')).length, 1);

    const notYes = await ask({ undo: leeWrote.id });
    assert.equal(notYes.status, 400);
    assert.deepEqual(await sameEvents(), [event]);
    assert.equal((await (await memory()).events({ kinds: ['message'] })).length, 3);

    assert.equal((await ask({ undo: event })).status, 200);
    const sams = await named('Sam Lee');
    assert.deepEqual(sams.map((p) => p.handles).sort(), [['+1 503 555 0101'], ['+1 503 555 0202']]);
    assert.deepEqual(await sameEvents(), []);
    assert.deepEqual(await named('Lee Park'), lee);
  });

  test('a replay gives the same people, merges included, and Forget of Messages takes the cards', async () => {
    await (await memory()).appendEvents(ANA);
    const event = await samLeeMerged();
    const built = await persons();
    assert.equal(built.length, 2);

    await resetProcessor(people.id);
    await run();
    assert.deepEqual(await persons(), built);

    await forget('messages');
    const m = await memory();
    assert.deepEqual(await persons(), []);
    assert.deepEqual(await m.events({ kinds: [CARD] }), []);
    assert.deepEqual(await sameEvents(), [event]);
  });

  test('a card event leaves the Messages row of Settings as it was: the row counts only messages', async () => {
    const messagesRow = async () => {
      const r = (await (await readSources()).json()) as {
        sources: { id: string; count: number; events: number }[];
      };
      return r.sources.find((s) => s.id === 'messages');
    };
    const card = ANA.filter((e) => e.kind === CARD);
    await (await memory()).appendEvents(ANA.filter((e) => e.kind !== CARD));
    const before = await messagesRow();
    assert.equal(before?.count, 3);

    await (await memory()).appendEvents(card);
    assert.deepEqual(await messagesRow(), before);
  });

  const ANA_PHONE = '+15035551234';
  const ANA_EMAIL = 'ana@example.com';
  const ANA_NEW = '+15035557777';
  const CHAT_DB = join(home, 'Library/Messages/chat.db');
  const CONTACTS_DB = join(
    home,
    'Library/Application Support/AddressBook/Sources/TEST/AddressBook-v22.abcddb'
  );
  const appleNs = (d: Date) =>
    BigInt(Math.floor(d.getTime() / 1000) - 978_307_200) * 1_000_000_000n;

  const sqlite = (db: string, sql: string) => {
    mkdirSync(dirname(db), { recursive: true });
    execFileSync('/usr/bin/sqlite3', [db], { input: sql });
  };

  /** A Messages database with one message from each of Ana's phone, address and other phone. */
  const anaChats = () => chatsFrom([ANA_PHONE, ANA_EMAIL, ANA_NEW]);

  /** A Messages database with one one-to-one chat per handle, each holding one message to the user. */
  function chatsFrom(handles: string[]): void {
    rmSync(CHAT_DB, { force: true });
    sqlite(
      CHAT_DB,
      `create table handle (ROWID integer primary key, id text);
  create table chat (ROWID integer primary key, chat_identifier text, display_name text, style integer);
  create table chat_message_join (chat_id integer, message_id integer);
  create table message (ROWID integer primary key, guid text, date integer, is_from_me integer, text text, attributedBody blob,
    handle_id integer, associated_message_type integer default 0, item_type integer default 0, thread_originator_guid text);
  ${handles
    .map(
      (h, i) => `insert into handle values (${i + 1}, '${h}');
  insert into chat values (${i + 1}, '${h}', null, 45);
  insert into message (ROWID, date, is_from_me, text, handle_id) values (${i + 101}, ${appleNs(new Date(NOW.getTime() - (handles.length - i) * 3_600_000))}, 0, 'see you then', ${i + 1});
  insert into chat_message_join values (${i + 1}, ${i + 101});`
    )
    .join('\n')}`
    );
  }

  /**
   * Ana's Contacts card, with her address and these phones; its row stays, so it is one card. Her
   * other phone, when not on it, is on a second card of its own, so its message names her there.
   */
  function anaCard(phones: string[]): void {
    const apart = phones.includes(ANA_NEW) ? [] : [ANA_NEW];
    rmSync(CONTACTS_DB, { force: true });
    sqlite(
      CONTACTS_DB,
      `create table ZABCDRECORD (Z_PK integer primary key, ZFIRSTNAME text, ZLASTNAME text, ZORGANIZATION text);
  create table ZABCDPHONENUMBER (Z_PK integer primary key, ZOWNER integer, ZFULLNUMBER text);
  create table ZABCDEMAILADDRESS (Z_PK integer primary key, ZOWNER integer, ZADDRESS text);
  insert into ZABCDRECORD values (1, 'Ana', 'Ruiz', null);
  insert into ZABCDRECORD values (2, 'Ana', null, null);
  insert into ZABCDEMAILADDRESS values (1, 1, '${ANA_EMAIL}');
  ${phones.map((p, i) => `insert into ZABCDPHONENUMBER values (${i + 1}, 1, '${p}');`).join('\n')}
  ${apart.map((p) => `insert into ZABCDPHONENUMBER values (99, 2, '${p}');`).join('\n')}`
    );
  }

  const ACCESS: AccessChoice = {
    aiReadsText: true,
    sources: {},
    folders: [],
    deep: { documents: false, searches: false, aiPrompts: false, fullDisk: false, messages: true }
  };

  let reads = 0;
  /** One read of the messages source, a minute after the last, with the people processor after it. */
  async function readChats(): Promise<void> {
    reads += 1;
    const now = new Date(NOW.getTime() + reads * 60_000);
    assert.equal((await readSource(messagesSource, { now, processors: [people] })).phase, 'done');
  }

  /** The people Ana's three chats make, each as the raw handles it holds, sorted. */
  async function anaPeople(): Promise<string[][]> {
    return (await persons())
      .map((p) => [...(p.handles as string[])].sort())
      .filter((h) => h.some((x) => [ANA_PHONE, ANA_EMAIL, ANA_NEW].includes(x)))
      .sort();
  }

  /** Ana's chats read once with her card holding `phones`, then read again with it holding `later`. */
  async function cardChanged(phones: string[], later: string[]): Promise<void> {
    await (await memory()).setSetting('access', ACCESS);
    anaChats();
    anaCard(phones);
    await readChats();
    anaCard(later);
    await readChats();
  }

  test('a phone added to a Contacts card after its first read links its person on the next read, with no Forget', async () => {
    await cardChanged([ANA_PHONE], [ANA_PHONE, ANA_NEW]);
    assert.deepEqual(await anaPeople(), [[ANA_NEW, ANA_PHONE, ANA_EMAIL].sort()]);
  });

  test('a phone taken off a Contacts card leaves its person on the next read', async () => {
    await cardChanged([ANA_PHONE, ANA_NEW], [ANA_PHONE]);
    assert.deepEqual(await anaPeople(), [[ANA_NEW], [ANA_EMAIL, ANA_PHONE].sort()].sort());
  });

  test("a Same person yes and a That's wrong correction both hold through the replay a changed card starts", async () => {
    const event = await samLeeMerged();
    const id = 'obs:one-person-replay';
    await seedBeliefs([
      {
        id,
        statement: 'You run every morning.',
        about: [],
        kind: 'habit',
        confidence: 'medium',
        status: 'heard',
        evidence: [],
        since: NOW.toISOString(),
        lastConfirmed: NOW.toISOString(),
        receipts: [],
        by: 'uuli.reveal'
      }
    ]);
    const { change } = await notRight(claimFor(id)!, { words: 'Only on weekends' });
    assert.ok(change);

    await cardChanged([ANA_PHONE, ANA_NEW], [ANA_PHONE]);
    // The card's change replayed the people: Ana's other phone is apart again.
    assert.equal((await anaPeople()).length, 2);
    assert.equal((await named('Sam Lee')).length, 1);
    assert.deepEqual(await sameEvents(), [event]);
    // The claim stays replaced by the user's words.
    assert.equal((await claimById(claimFor(id)!))?.status, 'superseded');
    const { standing } = await import('../src/lib/server/truth/now.ts');
    assert.ok(
      (await standing({ sources: ['you'] })).some((c) => c.words === 'Only on weekends'),
      'their words still stand'
    );
  });

  test('two Contacts cards with vanity numbers stay two people, and the letters give neither a phone key', async () => {
    await (await memory()).setSetting('access', ACCESS);
    const shops = ['flo@example.com', 'con@example.com'];
    chatsFrom(shops);
    rmSync(CONTACTS_DB, { force: true });
    sqlite(
      CONTACTS_DB,
      `create table ZABCDRECORD (Z_PK integer primary key, ZFIRSTNAME text, ZLASTNAME text, ZORGANIZATION text);
  create table ZABCDPHONENUMBER (Z_PK integer primary key, ZOWNER integer, ZFULLNUMBER text);
  create table ZABCDEMAILADDRESS (Z_PK integer primary key, ZOWNER integer, ZADDRESS text);
  insert into ZABCDRECORD values (1, null, null, 'Flo Shop');
  insert into ZABCDRECORD values (2, null, null, 'Con Tacts');
  insert into ZABCDPHONENUMBER values (1, 1, '1-800-FLOWERS');
  insert into ZABCDPHONENUMBER values (2, 2, '1-800-CONTACTS');
  insert into ZABCDEMAILADDRESS values (1, 1, '${shops[0]}');
  insert into ZABCDEMAILADDRESS values (2, 2, '${shops[1]}');`
    );
    await readChats();

    const found = (await persons()).filter((p) =>
      (p.handles as string[]).some((h) => shops.includes(h))
    );
    assert.deepEqual(found.map((p) => p.name).sort(), ['Con Tacts', 'Flo Shop']);
    assert.deepEqual(
      found.map((p) => p.keys),
      found.map((p) => [`email:${(p.handles as string[])[0]}`])
    );
  });
});
