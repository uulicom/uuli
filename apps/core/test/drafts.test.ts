// Drafts stay on this Mac and every one is journaled: the folder follows whether Documents syncs
// to iCloud, Make's drafts go through the journal, and Show in Finder opens only a drafts folder.
// A made-up home and memory, and a stand-in AI app.
import assert from 'node:assert/strict';
import {
  linkSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { basename, join } from 'node:path';
import { mock, test } from 'node:test';
import type { AccessChoice } from '@uuli/contract';
import * as platform from '@uuli/platform';
import { useThrowawayHome } from './home.ts';
import { byPlace } from './fake-embed.ts';

useThrowawayHome('drafts');
// The home Uuli reads (`readHome`): in a test, only a made-up one named here.
process.env.UULI_SCAN_HOME = process.env.HOME;

// The real Show in Finder opens Finder, so a stand-in records each path it is given instead.
// drafts.ts binds `showInFolder` when it first loads, so the stand-in must be in place before any
// import below.
const shownInFinder: string[] = [];
mock.module('@uuli/platform', {
  exports: {
    ...platform,
    showInFolder: async (path: string) => {
      shownInFinder.push(path);
      return true;
    }
  }
});

const { memory } = await import('@uuli/memory');
const { useEmbedder } = await import('@uuli/models');
useEmbedder(byPlace);
const { useCliRunner } = await import('../src/lib/server/ai/run.ts');
const { fakeCli } = await import('./fake-cli.ts');
const { NOTHING_FINISHED, draftsDir, isDraftPath, saveDraft, showDraft, withoutTitle, writeDraft } =
  await import('../src/lib/server/drafts.ts');
const { readJournal } = await import('../src/lib/server/organize/apply.ts');
const { GET: draftRoute, PATCH: patchDraft } = await import('../src/routes/api/draft/+server.ts');
const { keptWhere, makeLede, pieceLine, replyAsk, repliesShown } =
  await import('../src/lib/make/lines.ts');
const { endsOnPiece, olderVersions } = await import('../src/lib/draft-cards.ts');
const { GET: piecesRoute } = await import('../src/routes/api/chats/pieces/+server.ts');
const { wordsFor } = await import('../src/lib/platform.ts');

const home = process.env.HOME!;
const icloudDocuments = join(home, 'Library/Mobile Documents/com~apple~CloudDocs/Documents');

test('drafts stay on this Mac when Documents syncs to iCloud', async () => {
  mkdirSync(icloudDocuments, { recursive: true });
  try {
    assert.deepEqual(await draftsDir(), {
      dir: join(process.env.UULI_HOME!, 'Drafts'),
      local: true
    });
  } finally {
    rmSync(join(home, 'Library'), { recursive: true, force: true });
  }
  assert.deepEqual(await draftsDir(), {
    dir: join(home, 'Documents', 'Uuli Drafts'),
    local: false
  });
});

test('the draft route says drafts go to Documents when Documents does not sync', async () => {
  assert.deepEqual(await (await draftRoute()).json(), { local: false });
});

test("the draft route says drafts go to Uuli's own folder when Documents syncs", async () => {
  mkdirSync(icloudDocuments, { recursive: true });
  try {
    assert.deepEqual(await (await draftRoute()).json(), { local: true });
  } finally {
    rmSync(join(home, 'Library'), { recursive: true, force: true });
  }
});

test("Make's lede counts what waits and what is under way, and says what to do with neither", () => {
  assert.equal(makeLede(2, 1), '2 replies are waiting on you. 1 piece is in progress.');
  assert.equal(makeLede(1, 0), '1 reply is waiting on you.');
  assert.equal(makeLede(0, 3), '3 pieces are in progress.');
  assert.equal(
    makeLede(0, 0),
    'Say what you want. Uuli writes it the way you write, and never sends.'
  );
});

test("Make says where kept pieces are in this computer's words, and nothing while it does not know", () => {
  assert.equal(keptWhere(null, wordsFor('Mac')), '');
  assert.equal(
    keptWhere(false, wordsFor('Mac')),
    'Kept pieces are files in Documents, in Uuli Drafts, on this Mac.'
  );
  assert.equal(
    keptWhere(true, wordsFor('PC')),
    "Kept pieces are files in Uuli's own folder on this computer, because your Documents folder syncs to the cloud."
  );
});

test("a reply's chat opens on who and where, never on the other person's words", () => {
  const theirs = 'Are we still on for Friday? I need to book the table.';
  const listed = { ref: 'list:k1', who: 'Sam', app: 'Messages', place: null, text: theirs };
  const message = { ref: 'message:m1', who: 'Priya', app: 'Mail', place: null, text: theirs };
  assert.equal(replyAsk(listed), 'Draft a reply to Sam. It is the one on my list.');
  assert.equal(replyAsk(message), "Draft a reply to Priya's newest message in Mail.");
  for (const r of [listed, message]) assert.ok(!replyAsk(r).includes('Friday'));
  // Someone Uuli cannot name and the user's own note are not offered; the list's own come first.
  const unnamed = { ...message, ref: 'message:m2', who: null };
  const own = { ...listed, ref: 'list:k2', who: 'You', mine: true };
  assert.deepEqual(
    repliesShown([message, unnamed, own, listed]).map((r) => r.ref),
    ['list:k1', 'message:m1']
  );
});

test("a piece written again folds its earlier versions, and another reader's piece stays", () => {
  const card = (n: number, to: string | null, text: string) => ({ n, to, as: 'text', text });
  const lines = [
    { id: 'u1', role: 'you' },
    { id: 'a1', role: 'uuli', trail: { drafts: [card(1, 'Sam', 'Yes, still on for Friday.')] } },
    { id: 'a2', role: 'uuli', trail: { drafts: [card(1, 'Dana', 'The deposit is paid.')] } },
    { id: 'u2', role: 'you' },
    { id: 'a3', role: 'uuli', trail: { drafts: [card(1, 'Sam', 'Yes, Friday at 7.')] } }
  ];
  assert.deepEqual([...olderVersions(lines)], ['a1:1']);
  assert.equal(endsOnPiece(lines), true);
  assert.equal(
    endsOnPiece(lines, (line, n) => line === 'a3' && n === 1),
    false
  );
  assert.equal(
    endsOnPiece(lines, (line) => line === 'a1'),
    true
  );
  assert.equal(
    endsOnPiece([
      {
        id: 'two',
        role: 'uuli',
        trail: { drafts: [card(1, null, 'First'), card(2, null, 'Second')] }
      }
    ]),
    false
  );
  assert.equal(endsOnPiece(lines.slice(0, 4)), false);
  assert.equal(endsOnPiece([]), false);
});

test("Make's In progress lists each chat that holds a piece, newest card and version count", async () => {
  const db = (await memory()).db;
  const trail = (text: string) =>
    JSON.stringify({ drafts: [{ n: 1, to: 'Sam', as: 'text', text }] });
  try {
    await db.query(
      `insert into chats (id, title) values ('make-c1', 'Reply to Sam'), ('make-c2', 'No piece here')`
    );
    await db.query(
      `insert into chat_messages (id, chat_id, role, text, trail, created_at) values
         ('make-m1', 'make-c1', 'you', 'Say yes', null, now() - interval '3 minutes'),
         ('make-m2', 'make-c1', 'uuli', '', $1::jsonb, now() - interval '2 minutes'),
         ('make-m3', 'make-c1', 'uuli', '', $2::jsonb, now() - interval '1 minute'),
         ('make-m4', 'make-c2', 'uuli', 'Just an answer.', null, now())`,
      [trail('Yes, still on for Friday.'), trail('Yes, Friday at 7.\nSee you then.')]
    );
    const { pieces } = (await (await piecesRoute()).json()) as {
      pieces: { chat: string; versions: number; first: string; to: string; as: string }[];
    };
    const mine = pieces.filter((p) => p.chat.startsWith('make-'));
    assert.equal(mine.length, 1);
    assert.equal(mine[0].chat, 'make-c1');
    assert.equal(mine[0].versions, 2);
    assert.equal(mine[0].first, 'Yes, Friday at 7.');
    assert.equal(pieceLine({ ...mine[0], title: '', at: '' } as never), 'A text to Sam, version 2');
  } finally {
    await db.query(`delete from chats where id in ('make-c1', 'make-c2')`);
  }
});

test('an incomplete AI draft is refused without creating a file or an undo entry', async () => {
  await (
    await memory()
  ).setSetting('access', {
    aiReadsText: true,
    sources: {},
    folders: [],
    agent: { cli: 'claude' }
  } satisfies AccessChoice);
  const before = readJournal();
  const dir = (await draftsDir()).dir;
  const files = () => (existsSync(dir) ? readdirSync(dir) : []);
  const previous = files();
  for (const value of [
    { title: 'Lunch' },
    { title: 'Lunch', body: '# Lunch\n' },
    { title: 1, body: 'Hello' }
  ]) {
    useCliRunner(fakeCli(() => ({ value })).runner);
    assert.deepEqual(await writeDraft('outline', 'a lunch meeting'), {
      error: 'Your AI returned an incomplete draft. Try again.'
    });
  }
  assert.deepEqual(files(), previous);
  assert.deepEqual(readJournal(), before);
});

test('a draft Make writes is journaled too', async () => {
  const mem = await memory();
  await mem.setSetting('access', {
    aiReadsText: true,
    sources: {},
    folders: [],
    agent: { cli: 'claude' }
  } satisfies AccessChoice);
  const fake = fakeCli(() => ({ value: { title: 'Launch post', body: 'Hi', did: '' } }));
  useCliRunner(fake.runner);
  const draft = await writeDraft('post', 'a launch post');
  if ('error' in draft) assert.fail(draft.error);
  if (!('file' in draft)) assert.fail('a draft nothing held is saved');
  assert.equal(fake.runs.length, 1);
  const batches = readJournal();
  assert.equal(batches.length, 1);
  assert.equal(batches[0].id, draft.batchId);
  assert.equal(batches[0].action, 'write');
  assert.equal(batches[0].title, 'Launch post');
  assert.equal(draft.local, false);
  assert.ok(draft.file.startsWith((await draftsDir()).dir));
});

test('Show in Finder opens only drafts inside a drafts folder', async () => {
  // As the finder route passes it from the request body: a string, never normalised first.
  assert.equal(await isDraftPath((await draftsDir()).dir + '/../../Library'), false);
  assert.equal(await isDraftPath(join((await draftsDir()).dir, 'a.md')), true);
  // Uuli's own folder counts too, so a draft written while Documents synced can still be shown.
  assert.equal(await isDraftPath(join(process.env.UULI_HOME!, 'Drafts', 'a.md')), true);
  assert.equal(await isDraftPath(join(process.env.UULI_HOME!, 'Drafts') + '/../memory'), false);
});

test('Show in Finder refuses a path outside Uuli Drafts and never asks Finder', async () => {
  shownInFinder.length = 0;
  assert.equal(await showDraft('/etc/hosts'), false);
  assert.deepEqual(shownInFinder, []);
});

test('Show in Finder shows a draft inside Uuli Drafts once, at its resolved path', async () => {
  shownInFinder.length = 0;
  const { dir } = await draftsDir();
  assert.equal(await showDraft(dir + '/sub/../a.md'), true);
  assert.deepEqual(shownInFinder, [join(dir, 'a.md')]);
});

test('Show in Finder refuses a path that leaves Uuli Drafts through ..', async () => {
  shownInFinder.length = 0;
  // As the finder route passes it from the request body: a string, never normalised first.
  assert.equal(await showDraft((await draftsDir()).dir + '/../outside.md'), false);
  assert.deepEqual(shownInFinder, []);
});

test('a draft made at 11 pm is named for that day, not for UTC tomorrow', async () => {
  // New York, where UTC's date has already turned by 11 pm.
  const tz = process.env.TZ;
  process.env.TZ = 'America/New_York';
  try {
    const late = new Date(2026, 10, 23, 23, 0);
    const { file } = await saveDraft('Late note', 'Hi', { now: late });
    assert.equal(basename(file), '2026-11-23 late-note.md');
  } finally {
    if (tz === undefined) delete process.env.TZ;
    else process.env.TZ = tz;
  }
});

// Make with your AI's tools on: the AI's word that it did something shows only when one of the
// user's own tools finished a call on that request.
const said = {
  title: 'Lunch note',
  body: 'Lunch on Friday?',
  did: 'Saved it as a Gmail draft to Sam.'
};
const events = (...e: unknown[]) => e.map((x) => JSON.stringify(x)).join('\n');

/** Claude's stream: one call to the Gmail server, its result (an error or not), then the answer. */
function claudeStream(result: 'done' | 'error' | 'none', value: unknown = said): string {
  const call = {
    type: 'assistant',
    message: {
      role: 'assistant',
      content: [{ type: 'tool_use', id: 't1', name: 'mcp__gmail__create_draft', input: {} }]
    }
  };
  const back = {
    type: 'user',
    message: {
      role: 'user',
      content: [
        {
          tool_use_id: 't1',
          type: 'tool_result',
          ...(result === 'error' ? { is_error: true } : {}),
          content: [{ type: 'text', text: result === 'error' ? 'Not allowed.' : 'Draft saved.' }]
        }
      ]
    }
  };
  const answer = { type: 'result', subtype: 'success', is_error: false, structured_output: value };
  return result === 'none' ? events(answer) : events(call, back, answer);
}

/** Codex's events: one item per status given. */
function codexEvents(...items: { type: string; status: string }[]): string {
  return events(
    { type: 'thread.started' },
    ...items.map((item, i) => ({
      type: 'item.completed',
      item: { id: `item_${i}`, server: 'gmail', tool: 'create_draft', ...item }
    })),
    { type: 'turn.completed' }
  );
}

async function make(
  cli: 'claude' | 'codex',
  tools: boolean,
  stdout: string | undefined,
  value: unknown = said
) {
  await (
    await memory()
  ).setSetting('access', {
    aiReadsText: true,
    sources: {},
    folders: [],
    agent: { cli },
    agentTools: tools
  } satisfies AccessChoice);
  useCliRunner(fakeCli(() => ({ value, stdout })).runner);
  const draft = await writeDraft('post', 'a lunch note, saved as a Gmail draft to Sam');
  if ('error' in draft) assert.fail(draft.error);
  return draft;
}

test("with Claude's tool call finished, Make shows what the AI said it did", async () => {
  const draft = await make('claude', true, claudeStream('done'));
  assert.equal(draft.did, said.did);
  assert.equal(draft.notDone, undefined);
});

test('with Codex, the tools switch gives Make no tools, so it shows what the AI said as with tools off', async () => {
  // Codex cannot stop to ask before a tool runs (docs/decisions/2026-12-10_your-ais-tools-ask-you-first.md).
  for (const events of [
    codexEvents({ type: 'mcp_tool_call', status: 'completed' }),
    codexEvents({ type: 'mcp_tool_call', status: 'failed' }),
    codexEvents({ type: 'command_execution', status: 'completed' }),
    undefined
  ]) {
    const draft = await make('codex', true, events);
    assert.equal(draft.did, said.did);
    assert.equal(draft.notDone, undefined);
  }
});

test("with only refused or failed tool calls, Make says it can't confirm it was done instead", async () => {
  const cases = [
    await make('claude', true, claudeStream('error')),
    await make('claude', true, claudeStream('none'))
  ];
  for (const draft of cases) {
    assert.equal(draft.did, undefined);
    assert.equal(draft.notDone, NOTHING_FINISHED);
  }
  assert.equal(
    NOTHING_FINISHED,
    "None of your own tools finished, so Uuli can't confirm it was done."
  );
});

test('with tools on and nothing claimed, Make shows neither line, as today', async () => {
  const draft = await make('claude', true, claudeStream('none', { ...said, did: '' }));
  assert.equal(draft.did, undefined);
  assert.equal(draft.notDone, undefined);
});

test('with tools off, Make shows what the AI said as today', async () => {
  const draft = await make('codex', false, undefined);
  assert.equal(draft.did, said.did);
  assert.equal(draft.notDone, undefined);
});

// Drafts fill what Uuli knows: the user's own name, read only from sources they chose.
const names = await import('../src/lib/server/writing/name.ts');
const { gitUserName, nameLine, ownName } = names;
const { keepTold } = await import('../src/lib/server/you-told.ts');
const { GET: revealRoute } = await import('../src/routes/api/reveal/+server.ts');
const { draftPrompt, draftSystem, readByOthers, replyables, replyable } =
  await import('../src/lib/server/drafts.ts');
const { WRITE_AS_THEM } = await import('../src/lib/server/live/draft-tool.ts');
const { here } = await import('../src/lib/server/words.ts');
const { FACTS_RULE, FILL_RULE, PUBLIC_RULE } = await import('../src/lib/server/writing/rules.ts');
const { POST: draftPost } = await import('../src/routes/api/draft/+server.ts');
const { writeFileSync: writeFile, rmSync: rm } = await import('node:fs');

const access = async (sources: AccessChoice['sources']) =>
  (await memory()).setSetting('access', {
    aiReadsText: true,
    sources,
    folders: [],
    agent: { cli: 'claude' }
  } satisfies AccessChoice);

test("git's [user] name is read from its own section only", () => {
  const text =
    '[core]\n\tname = not-this\n[user]\n\temail = w@example.com\n\tname = "Wren Halloway"\n';
  assert.equal(gitUserName(text), 'Wren Halloway');
  assert.equal(gitUserName('[core]\n\tname = x\n'), null);
});

test("the user's name comes from the reveal, else their git identity with Code on, never guessed", async () => {
  const mem = await memory();
  const gitconfig = join(home, '.gitconfig');
  writeFile(gitconfig, '[user]\n\tname = Wren Halloway\n');
  try {
    await access({});
    assert.equal(await ownName(), null, 'Code is off, so git is not read');
    await access({ git: true });
    assert.equal(await ownName(), 'Wren Halloway');
    await mem.saveReveal('r:wren', 'run:wren', {
      headline: 'Someone who fixes clocks.',
      name: 'Wren',
      observations: [],
      questions: [],
      withheld: []
    } as never);
    assert.equal(await ownName(), 'Wren', "the reveal's name comes first");
    await mem.db.query(`delete from reveals where id = 'r:wren'`);
    assert.match(nameLine(null), /write no name.*never use a name from your own account/);
    assert.match(
      nameLine('Wren Halloway'),
      /^Their name: Wren Halloway\. .*"this is Wren".*never write a \[your name\] blank/
    );
  } finally {
    rm(gitconfig, { force: true });
  }
});

test('a name the user told Uuli is read from their own words, and only a name', () => {
  const { nameIn } = names;
  assert.equal(nameIn('My name is Wren Halloway, not Sam.'), 'Wren Halloway');
  assert.equal(nameIn("my name's wren"), 'Wren', 'typed alone, lower case');
  assert.equal(nameIn('Please call me Wren from now on'), 'Wren');
  assert.equal(nameIn('My name is not Sam'), null);
  assert.equal(nameIn('my name is on the rota for Friday'), null);
  assert.equal(nameIn('Can you call me tomorrow'), null);
  assert.equal(nameIn('Sam rang about the clock fair'), null);
});

test('a scratch copy names the user from what they told Uuli or their git identity, never the reveal', async () => {
  const mem = await memory();
  const gitconfig = join(home, '.gitconfig');
  writeFile(gitconfig, '[user]\n\tname = Wren Halloway\n');
  // A reveal written on a login that is not theirs: the AI named the login's owner.
  await mem.saveReveal('r:login', 'run:login', {
    headline: 'Someone who fixes clocks.',
    name: 'Sam',
    observations: [],
    questions: [],
    withheld: []
  } as never);
  const context = process.env.NODE_TEST_CONTEXT;
  try {
    await access({ git: true });
    assert.equal(await ownName(), 'Sam', "the owner's own copy keeps the reveal's name");
    delete process.env.NODE_TEST_CONTEXT;
    assert.equal(await ownName(), 'Wren Halloway', 'a scratch copy takes their git identity');
    const shown = (await (await revealRoute()).json()) as { reveal: { name?: string } };
    assert.equal(shown.reveal.name, 'Wren', 'Home and the reveal greet them by it');

    const told = await keepTold('My name is Robin Ash, not Wren.', 'told');
    assert.ok('handle' in told);
    assert.equal(await ownName(), 'Robin Ash', 'what they told Uuli comes first');
    if (context !== undefined) process.env.NODE_TEST_CONTEXT = context;
    assert.equal(await ownName(), 'Robin Ash', 'in the owner copy too');
    await mem.db.query(`delete from claims where handle = $1`, [told.handle]);
  } finally {
    if (context !== undefined) process.env.NODE_TEST_CONTEXT = context;
    await mem.db.query(`delete from reveals where id = 'r:login'`);
    rm(gitconfig, { force: true });
  }
});

test("Make's prompt names the user, so a script never says [your name]", async () => {
  const gitconfig = join(home, '.gitconfig');
  writeFile(gitconfig, '[user]\n\tname = Wren Halloway\n');
  try {
    await access({ git: true });
    const built = await draftPrompt('outline', 'the 60-second sponsor read for the clock fair');
    assert.match(built.text, /Their name: Wren Halloway\./);
    assert.match(built.text, /when they ask for the script or the read itself, write it in full/);
  } finally {
    rm(gitconfig, { force: true });
  }
});

test('every draft prompt keeps to sourced details, fills the piece and keeps public replies private', () => {
  for (const system of [draftSystem(here), WRITE_AS_THEM]) {
    assert.ok(system.includes(FACTS_RULE));
    assert.ok(system.includes(FILL_RULE));
    assert.ok(system.includes(PUBLIC_RULE));
  }
  assert.match(FACTS_RULE, /Never guess anyone's gender/);
  assert.match(PUBLIC_RULE, /schedule, shifts/);
});

test("Make's draft goes by the user's latest word and raises time they keep free", async () => {
  const { LATEST_WORD_RULE, WRITE_LIMITS_RULE } = await import('../src/lib/server/answer-rules.ts');
  const built = await draftPrompt('outline', 'a note to the clock fair about Sunday');
  assert.ok(built.system.includes(LATEST_WORD_RULE));
  assert.ok(built.system.includes(WRITE_LIMITS_RULE));
});

/** An open list item from Ines, a Discord alert in a channel, a text, and lines Make must skip. */
async function seedReplyables(now: Date) {
  const db = (await memory()).db;
  const at = (h: number) => new Date(now.getTime() - h * 3_600_000).toISOString();
  await db.query(
    `insert into keepers (id, kind, title, detail, who, app, title_by, status, found) values
       ('k:ines', 'ask', 'Can you send the gear ratios?', null, 'Ines Corr', 'Messages', 'them', 'open', $1),
       ('k:mine', 'promise', 'I will send them Friday', null, 'Ines Corr', 'Messages', 'you', 'open', $1),
       ('k:scam', 'scam', 'Looks like a scam', 'Pay the fee', 'Parcel Desk', 'Messages', 'them', 'open', $1),
       ('k:done', 'ask', 'Old ask', null, 'Ines Corr', 'Messages', 'them', 'done', $1)`,
    [at(2)]
  );
  await db.query(
    `insert into moments (id, at, source, app, kind, title, detail, who, conversation, from_me) values
       ('discord:1', $1, 'alerts', 'Discord', 'alert', 'spoke_fan in #workshop', 'Is the next video out this week?', 'spoke_fan', null, false),
       ('imessage:9', $2, 'messages', 'Messages', 'message', 'Ines Corr', 'Can you send the gear ratios?', 'Ines Corr', '+15550009', false),
       ('imessage:10', $2, 'messages', 'Messages', 'message', 'Ines Corr', 'Mine, not to reply to', 'Ines Corr', '+15550009', true),
       ('imessage:11', $3, 'messages', 'Messages', 'message', 'Ines Corr', 'Too old to offer', 'Ines Corr', '+15550009', false)`,
    [at(1), at(3), at(24 * 30)]
  );
}

async function clearReplyables() {
  const db = (await memory()).db;
  await db.query(`delete from keepers where id like 'k:%'`);
  await db.query(
    `delete from moments where id in ('discord:1', 'imessage:9', 'imessage:10', 'imessage:11')`
  );
}

test('Make offers open list items and recent messages from others to reply to', async () => {
  const now = new Date();
  await seedReplyables(now);
  try {
    const got = await replyables(now);
    assert.deepEqual(
      got.map((r) => [r.ref, r.who, r.app, r.place, r.text]),
      [
        ['list:k:ines', 'Ines Corr', 'Messages', null, 'Can you send the gear ratios?'],
        // An item whose title the user wrote is one to answer too: who wrote it is not read.
        ['list:k:mine', 'Ines Corr', 'Messages', null, 'I will send them Friday'],
        // The same words as the list item are offered once.
        [
          'message:discord:1',
          'spoke_fan',
          'Discord',
          '#workshop',
          'Is the next video out this week?'
        ]
      ]
    );
    assert.equal(readByOthers(got[0]), false, 'a text is private');
    assert.equal(readByOthers(got[2]), true, 'a channel is read by others');
    assert.equal(
      await replyable('message:imessage:10', now),
      null,
      'their own message is not offered'
    );
  } finally {
    await clearReplyables();
  }
});

test("a picked channel message says who and where, fences their words and keeps the reply's details private", async () => {
  const now = new Date();
  await seedReplyables(now);
  try {
    await access({});
    const picked = await replyable('message:discord:1', now);
    assert.ok(picked);
    const built = await draftPrompt('reply', '', picked.text, picked);
    assert.match(built.text, /A reply in Discord #workshop to /);
    assert.match(built.text, /Others can read this reply: keep anything personal out of it/);
    assert.match(built.text, /Is the next video out this week\?/);
    const text = await draftPrompt(
      'reply',
      '',
      'Can you send the gear ratios?',
      await replyable('list:k:ines', now)
    );
    assert.match(text.text, /A reply in Messages to /);
    assert.doesNotMatch(text.text, /Others can read this reply/);
  } finally {
    await clearReplyables();
  }
});

test('Make replies to a picked message with nothing pasted', async () => {
  const now = new Date();
  await seedReplyables(now);
  try {
    await access({});
    const fake = fakeCli(() => ({ value: { title: 'Re: next video', body: 'Sunday.', did: '' } }));
    useCliRunner(fake.runner);
    const post = (body: unknown) =>
      draftPost({
        request: new Request('http://x/api/draft', { method: 'POST', body: JSON.stringify(body) })
      } as never);
    const res = await post({ mode: 'reply', ask: '', replyTo: '', pick: 'message:discord:1' });
    assert.equal(res.status, 200);
    assert.equal(fake.runs.length, 1);
    assert.match(fake.runs[0].input, /Is the next video out this week\?/);
    assert.match(fake.runs[0].input, /Others can read this reply/);
    // A ref Uuli does not hold, and nothing pasted, is still empty.
    assert.equal((await post({ mode: 'reply', ask: '', pick: 'message:nope' })).status, 400);
    const list = await (await draftRoute({ url: new URL('http://x/api/draft?replyable') })).json();
    assert.equal(list.replyables.length, 3);
  } finally {
    await clearReplyables();
  }
});

// A post showed its heading twice: once as the card's title and again as the body's first line.
test("a draft's body never says its title again on its first line", () => {
  const title = 'This month at knit club: little foxes';
  assert.equal(
    withoutTitle(title, '## This month at knit club: little foxes\n\nWe meet on Tuesdays.'),
    'We meet on Tuesdays.'
  );
  assert.equal(withoutTitle(title, '**This month at knit club, little foxes**\nHi'), 'Hi');
  assert.equal(
    withoutTitle(title, '## What to bring\n\nA hook.'),
    '## What to bring\n\nA hook.',
    'a different heading stays'
  );
  assert.equal(withoutTitle(title, 'We meet on Tuesdays.'), 'We meet on Tuesdays.');
});

test("Make says what a line it holds says against the request, from state by id, never the AI's words", async () => {
  // Eval 11 gap 3.8: a draft that put the brake pads off to January, with no word of the warning.
  // docs/decisions/2026-12-09_uuli-speaks-only-from-state-or-stays-silent.md
  const mem = await memory();
  await mem.setSetting('access', {
    aiReadsText: true,
    sources: {},
    folders: [],
    agent: { cli: 'claude' }
  } satisfies AccessChoice);
  const due = new Date();
  due.setDate(due.getDate() + 3);
  const day = `${due.getFullYear()}-${String(due.getMonth() + 1).padStart(2, '0')}-${String(due.getDate()).padStart(2, '0')}`;
  await mem.db.query(
    `insert into keepers (id, kind, title, title_by, status, due_day, evidence, found)
     values ('k-pads', 'promise', 'Replace the van brake pads', 'you', 'open', $1, '[]', now())`,
    [day]
  );
  let prompt = '';
  const fake = fakeCli((run) => {
    prompt = run.input;
    const line = run.input.split('\n').find((l) => /^\[\d+\].*brake pads/.test(l));
    const n = line ? Number(/^\[(\d+)\]/.exec(line)![1]) : 99;
    // Its own words in `check` are never shown, whatever they say.
    return {
      value: {
        title: 'Pads in January',
        body: 'Can we leave the pads till January?',
        did: '',
        check: 'Before you send: the pads are fine.',
        check_lines: [n]
      }
    };
  });
  useCliRunner(fake.runner);
  const draft = await writeDraft('post', 'tell the team the van brake pads wait till January');
  if ('error' in draft) assert.fail(draft.error);
  assert.match(prompt, /^\[\d+\].*brake pads/m, 'the item went as a numbered line');
  assert.match(draft.kept ?? '', /^Before you send: Replace the van brake pads, due \w{3} /);
  assert.doesNotMatch(draft.kept ?? '', /are fine/);
  assert.doesNotMatch(draft.body, /Before you send/);
  // A number that names no line with an id says nothing.
  useCliRunner(
    fakeCli(() => ({ value: { title: 'Hi', body: 'Hi Arlo.', did: '', check_lines: [404] } }))
      .runner
  );
  const plain = await writeDraft('post', 'say hi to the team');
  if ('error' in plain) assert.fail(plain.error);
  assert.equal(plain.kept, undefined);
  await mem.db.query(`delete from keepers where id = 'k-pads'`);
});

test('in a test, a draft is never written at the real home, even when HOME was put back', async () => {
  const { userInfo } = await import('node:os');
  const kept = process.env.HOME;
  try {
    process.env.HOME = userInfo().homedir;
    await assert.rejects(draftsDir(), /real home/);
    delete process.env.HOME;
    await assert.rejects(draftsDir(), /real home/);
  } finally {
    process.env.HOME = kept;
  }
  for (const key of ['UULI_HOME', 'UULI_SCAN_HOME'] as const) {
    const original = process.env[key]!;
    try {
      process.env[key] = join(userInfo().homedir, 'Documents');
      await assert.rejects(draftsDir(), /real home/);
    } finally {
      process.env[key] = original;
    }
  }
  assert.ok((await draftsDir()).dir.length > 0, 'the throwaway home still works');
});

// Windows can create a hard link without the extra permission for symbolic links.
function replaceWithLink(target: string, file: string) {
  rmSync(file);
  try {
    symlinkSync(target, file);
  } catch (error) {
    if (process.platform !== 'win32' || (error as NodeJS.ErrnoException).code !== 'EPERM')
      throw error;
    linkSync(target, file);
  }
}

test('Make reopens the saved version by its journal ID, including older and same-title drafts', async () => {
  const first = await saveDraft('My notes', 'First version');
  const second = await saveDraft('My notes', 'Second version');
  const get = (query: string) =>
    draftRoute({ url: new URL('http://localhost/api/draft?' + query) });
  const entries = (await (await get('saved')).json()).drafts;
  assert.deepEqual(
    entries.slice(0, 2).map((entry: { file: string }) => entry.file),
    [second.file, first.file]
  );
  writeFileSync(first.file, '# My notes\n\nEdited on disk.');
  assert.equal((await (await get('id=' + first.batchId)).json()).draft.body, 'Edited on disk.');
  assert.equal((await get('id=../other.md')).status, 404);
  replaceWithLink(second.file, first.file);
  assert.equal((await get('id=' + first.batchId)).status, 404);
  rmSync(first.file);
  assert.equal((await get('id=' + first.batchId)).status, 404);
  assert.match((await (await get('id=' + second.batchId)).json()).draft.body, /Second version/);
});

const patch = (id: string, revision: string, change: { body: string } | { undo: string }) =>
  patchDraft({
    request: new Request('http://localhost/api/draft', {
      method: 'PATCH',
      body: JSON.stringify({ id, revision, ...change })
    })
  });

test('a saved file can be edited in place and undone after reopening', async () => {
  const first = await saveDraft('Shift brief', 'First shift');
  const other = await saveDraft('Shift brief', 'Second shift');
  const change = await patch(first.batchId, first.revision, { body: 'Revised shift' });
  assert.equal(change.status, 200);
  const { draft } = await change.json();
  assert.equal(draft.file, first.file);
  assert.equal(readFileSync(first.file, 'utf8'), '# Shift brief\n\nRevised shift');
  assert.match(readFileSync(other.file, 'utf8'), /Second shift/);
  const view = await draftRoute({ url: new URL('http://localhost/api/draft?id=' + first.batchId) });
  const open = (await view.json()).draft;
  assert.equal(open.body, 'Revised shift');
  assert.ok(open.undo);
  assert.equal((await patch(first.batchId, open.revision, { undo: open.undo })).status, 200);
  assert.equal(readFileSync(first.file, 'utf8'), '# Shift brief\n\nFirst shift\n');
});

test('stale edits, stale undo and files replaced by links leave the current contents alone', async () => {
  const saved = await saveDraft('Working notes', 'Start');
  const results = await Promise.all(
    ['Page one', 'Page two'].map((body) => patch(saved.batchId, saved.revision, { body }))
  );
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  const { draft } = await results.find((r) => r.ok)!.json();
  writeFileSync(saved.file, 'Edited in another app');
  assert.equal((await patch(saved.batchId, draft.revision, { body: 'Later' })).status, 409);
  assert.equal((await patch(saved.batchId, draft.revision, { undo: draft.undo })).status, 409);
  assert.equal(readFileSync(saved.file, 'utf8'), 'Edited in another app');
  const target = await saveDraft('Different file', 'Keep');
  replaceWithLink(target.file, saved.file);
  assert.equal((await patch(saved.batchId, target.revision, { body: 'Later' })).status, 404);
  assert.equal((await patch(target.file, target.revision, { body: 'Later' })).status, 404);
  assert.equal(readFileSync(target.file, 'utf8'), '# Different file\n\nKeep\n');
});

test('reopening during two saves returns a complete draft and keeps one undo', async () => {
  const saved = await saveDraft('Shift rota', 'Original');
  const read = () => draftRoute({ url: new URL('http://localhost/api/draft?id=' + saved.batchId) });
  const [one, two, ...opened] = await Promise.all([
    patch(saved.batchId, saved.revision, { body: 'Monday' }),
    patch(saved.batchId, saved.revision, { body: 'Tuesday' }),
    ...Array.from({ length: 6 }, read)
  ]);
  assert.deepEqual([one.status, two.status].sort(), [200, 409]);
  const { draft } = await (one.ok ? one : two).json();
  assert.ok(draft.body === 'Monday' || draft.body === 'Tuesday');
  for (const response of opened) {
    assert.equal(response.status, 200);
    const { draft: view } = await response.json();
    assert.ok(view.body === 'Original\n' || view.body === draft.body);
  }
  assert.equal((await (await read()).json()).draft.body, draft.body);
  assert.equal((await patch(saved.batchId, draft.revision, { undo: draft.undo })).status, 200);
  assert.equal((await (await read()).json()).draft.body, 'Original\n');
});

test('a draft with another hard link stays out of search and edits until it has one name', async () => {
  const saved = await saveDraft('Only copy', 'Unchanged');
  const other = join(home, 'other.md');
  linkSync(saved.file, other);
  const list = async () =>
    (await (await draftRoute({ url: new URL('http://localhost/api/draft?saved') })).json()).drafts;
  const match = (draft: { id: string }) => draft.id === saved.batchId;
  assert.equal((await list()).some(match), false);
  assert.equal((await patch(saved.batchId, saved.revision, { body: 'Later' })).status, 404);
  assert.equal(readFileSync(other, 'utf8'), '# Only copy\n\nUnchanged\n');
  rmSync(other);
  assert.equal((await list()).some(match), true);
});

test('a brief in the local iCloud fallback edits the same file', async () => {
  mkdirSync(icloudDocuments, { recursive: true });
  try {
    const saved = await saveDraft('Local brief', 'Here');
    assert.equal(saved.local, true);
    assert.ok((await patch(saved.batchId, saved.revision, { body: 'Still here' })).ok);
    assert.equal(readFileSync(saved.file, 'utf8'), '# Local brief\n\nStill here');
  } finally {
    rmSync(join(home, 'Library'), { recursive: true, force: true });
  }
});

test('Revise with Uuli needs a chat that can read this exact file', async () => {
  const mem = await memory();
  const previous = await mem.getSetting('access');
  const access = {
    agent: { cli: 'codex' },
    liveReads: true,
    aiReadsText: true,
    folders: [],
    sources: {}
  };
  const open = async (id: string) =>
    (await (await draftRoute({ url: new URL('http://localhost/api/draft?id=' + id) })).json())
      .draft;
  try {
    const piece = await saveDraft('Winter', 'First');
    await saveDraft('Winter', 'Second');
    await mem.setSetting('access', access);
    assert.equal(
      (await open(piece.batchId)).revisionPath,
      '~/Documents/Uuli Drafts/' + basename(piece.file)
    );
    for (const limit of [
      { agent: null },
      { liveReads: false },
      { aiReadsText: false },
      { privateMode: true },
      { titlesOnly: ['~/Documents'] }
    ]) {
      await mem.setSetting('access', { ...access, ...limit });
      const draft = await open(piece.batchId);
      assert.equal(draft.revisionPath, null);
      assert.match(draft.body, /First/);
    }
    await mem.setSetting('access', access);
    mkdirSync(icloudDocuments, { recursive: true });
    const local = await saveDraft('Private', 'Local');
    assert.equal((await open(local.batchId)).revisionPath, null);
  } finally {
    await mem.setSetting('access', previous);
    rmSync(icloudDocuments, { recursive: true, force: true });
  }
});
