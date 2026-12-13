// Your voice: the style measures, register tagging, writing-request detection and the corpus guard.
// Fictional text only.
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import type { AccessChoice, Guardrail, Source, SourceKind } from '@uuli/contract';
import { rulesFor } from '@uuli/funnel';
import { examplesSection, numberedExamples, sourceLine } from '../src/lib/server/writing/cite.ts';
import { guardPiece } from '../src/lib/server/writing/guard.ts';
import { pickSample } from '../src/lib/server/writing/guide.ts';
import { registerOf } from '../src/lib/server/writing/register.ts';
import { describeStyle, measure, profileOf } from '../src/lib/server/writing/style.ts';
import { mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emptyMemory, useThrowawayHome } from './home.ts';
import { execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { byPlace } from './fake-embed.ts';

const dir = useThrowawayHome('writing', { tmp: true, closeMemory: true });
const home = join(dir, 'home');
process.env.UULI_SCAN_HOME = home;

const { Memory, memory } = await import('@uuli/memory');
const { useEmbedder } = await import('@uuli/models');
const { refreshCorpus, writingMessages } = await import('#lib/server/writing/corpus.ts');
const { addCorrection, editGuide, notLikeMe, removeCorrection, writeGuide } =
  await import('#lib/server/writing/guide.ts');
const { forgetState, saveChoice, saveState, writingChoice, writingState, WRITING_PROCESSOR } =
  await import('#lib/server/writing/state.ts');
const { setStudy } = await import('#lib/server/writing/study.ts');
const { forget } = await import('#lib/server/forget.ts');
const { processorCursor } = await import('#lib/server/processors/run.ts');
const { jumpSource, readSource } = await import('#lib/server/sources/read.ts');
const { messagesSource } = await import('#lib/server/sources/messages.ts');
const { sweepNow } = await import('#lib/server/watch/sweep.ts');
const { holdAt, holdMethod, holdStateSave } = await import('./hold.ts');
const { standInAgent } = await import('./stand-in-agent.ts');

// Each text gets its own direction, so no line is close by meaning to anything else. The blocks
// that read the corpus set it in their own before.
const apart = byPlace;
after(() => useEmbedder(null));

const TEXTER = [
  'yep on it',
  'yep on it, leaving at 6',
  'omg yes 🙌',
  'can u grab bread on the way',
  "haha that's so good",
  'yep on it',
  'running 10 min late sorry!!',
  "i'll sort it tonight",
  'love that 🙌',
  "don't worry about it",
  'see u at rosas',
  "i'm so in"
];

const FORMAL = [
  'Thank you for sending the draft. I have read it twice and I think the second section needs more work.',
  'The timeline is realistic. However, the budget does not cover the second round of interviews.',
  'I am not able to attend on Thursday. Could we move the review to Friday morning?',
  'Please find the notes below. I have marked the parts that need a decision from the team.',
  'We shipped the order page fix this morning. It is working on Safari again.',
  'I do not think we should change the logo again. The current version tested well.',
  'The case study is ready for review. It covers the brief, the process and the results.',
  'I will send the revised proposal on Monday. It includes the new pricing by phase.'
];

test('style measures: a lowercase texter with emoji and a capitalised formal writer', () => {
  const t = measure(TEXTER);
  assert.equal(t.pieces, 12);
  assert.ok(t.lowerStart > 0.9, `lowerStart ${t.lowerStart}`);
  assert.ok(t.allLower > 0.5);
  assert.ok(t.emoji > 0.1 && t.topEmoji.includes('🙌'));
  assert.ok(t.endings.none > 0.5);
  assert.ok(t.sentenceWords < 6);
  assert.equal(t.lowerI, 1);
  assert.equal(t.openers[0].text, 'yep');
  assert.equal(t.per100.emDashes, 0, 'counts only: the guide says what they never do');

  const f = measure(FORMAL);
  assert.equal(f.lowerStart, 0);
  assert.equal(f.emoji, 0);
  assert.ok(f.endings.full > 0.7);
  assert.ok(f.sentenceWords > 7, `sentenceWords ${f.sentenceWords}`);
  assert.equal(f.exclaim, 0);
});

test('style measures count em-dashes, semicolons and list lines', () => {
  const dash = String.fromCharCode(0x2014);
  const m = measure([
    `We tried it${dash}it broke.`,
    'Two things; both small.',
    'Plan:\n- ship it\n- tell the team',
    'Fine.',
    'Done.',
    'Next week.',
    'Sure.',
    'Ok.'
  ]);
  assert.ok(m.per100.emDashes > 0);
  assert.ok(m.per100.semicolons > 0);
  assert.ok(m.lists > 0);
});

test('the profile measures registers with four pieces or more, and describes them plainly', () => {
  const p = profileOf([
    ...TEXTER.map((text) => ({ register: 'texting', text })),
    ...FORMAL.slice(0, 3).map((text) => ({ register: 'long-form', text }))
  ]);
  assert.ok(p.registers.texting);
  assert.equal(p.registers['long-form'], undefined);
  const lines = describeStyle(p.registers.texting!, 'texting');
  assert.match(lines, /starts lowercase/);
  assert.match(lines, /"yep"/);
  assert.ok(!lines.includes(String.fromCharCode(0x2014)));
});

test('register tagging by source, group, work words and document name', () => {
  assert.equal(registerOf({ source: 'messages', text: 'on my way', group: false }), 'texting');
  assert.equal(
    registerOf({
      source: 'messages',
      text: 'can someone review the PR before deploy',
      group: true
    }),
    'team-chat'
  );
  assert.equal(
    registerOf({ source: 'messages', text: 'who is up for tacos', group: true }),
    'texting'
  );
  assert.equal(registerOf({ source: 'commits', text: 'Fix the order page' }), 'team-chat');
  assert.equal(registerOf({ source: 'videos', text: 'so today we are fixing a bike' }), 'spoken');
  assert.equal(
    registerOf({ source: 'documents', text: 'x', origin: 'Episode 12 script.md' }),
    'spoken'
  );
  assert.equal(
    registerOf({ source: 'documents', text: 'x', origin: 'Halden proposal.md' }),
    'long-form'
  );
  assert.equal(registerOf({ source: 'prompts', text: 'fix the failing test' }), 'team-chat');
});

test("the corpus guard drops secrets, and a rule of the user's own keeps nothing out", () => {
  const own: Guardrail = {
    id: 'u1',
    kind: 'never_say',
    phrase: 'the lisbon wedding',
    builtin: false,
    enabled: true
  };
  const money: Guardrail = {
    id: 'builtin:money',
    kind: 'never_say',
    phrase: 'money and finances',
    category: 'money',
    builtin: true,
    enabled: true
  };
  const rules = rulesFor('writing', [own, money]);
  assert.ok(rules.every((r) => r.kind === 'never_store'));
  assert.equal(guardPiece('yep on it, leaving at 6', rules), null);
  assert.equal(
    guardPiece('my token is ghp' + '_abcdefghijklmnopqrstuvwxyz0123456789', rules),
    'secret'
  );
  // A rule is a topic the user's AI applies, never words matched here, built-in topics too.
  assert.equal(guardPiece('so excited for the Lisbon wedding', rules), null);
  assert.equal(guardPiece('paid the mortgage today', rules), null);
  // The secrets check is always on, even with its switch saved off.
  const credsOff: Guardrail = {
    ...money,
    id: 'builtin:credentials',
    category: 'credentials',
    enabled: false
  };
  assert.notEqual(
    guardPiece('the wifi password is on the fridge', rulesFor('writing', [credsOff])),
    null
  );
});

test('the guide sample is varied, and its lines are trimmed', () => {
  const rows = Array.from({ length: 40 }, (_, i) => ({
    id: `p${i}`,
    source: 'messages',
    register: 'texting',
    text: `piece ${i} ${'word '.repeat(3 + i * 4)}end`,
    origin: 'Messages',
    words: 4 + i * 4,
    at: null
  }));
  const sample = pickSample(rows);
  assert.ok(sample.length <= 10 && sample.length >= 8);
  // Spread from short to long, not ten of the same length.
  assert.ok(sample[0].words < sample[sample.length - 1].words);
  const { lines } = numberedExamples(sample, 300, 4);
  assert.ok(lines[0].startsWith('[4] Messages, a one-to-one chat: '));
  assert.ok(lines.every((l) => l.length <= 300 + 60));
});

test('a stored piece keeps its source, and the prompt line carries it', async () => {
  const { Memory } = await import('@uuli/memory');
  const mem = await Memory.temporary();
  const at = new Date(2025, 5, 9, 19, 4).toISOString();
  await mem.upsertWriting([
    {
      id: 'msg:imessage:4811',
      source: 'messages',
      register: 'texting',
      text: 'yep on it, will send tonight',
      origin: 'Messages',
      words: 6,
      at,
      embedding: null,
      app: 'Messages',
      conversation: '+15035550101',
      conversation_name: 'Sam',
      is_group: false,
      from_me: true,
      native_id: 'imessage:4811'
    },
    {
      id: 'msg:whatsapp:9',
      source: 'messages',
      register: 'texting',
      text: 'who is in for kayaking',
      origin: 'WhatsApp',
      words: 5,
      at,
      embedding: null,
      app: 'WhatsApp',
      conversation: '1203@g.us',
      conversation_name: 'Paddlers',
      is_group: true,
      from_me: true,
      native_id: 'whatsapp:9'
    }
  ]);
  const rows = await mem.writingPieces({ register: 'texting' });
  const mine = rows.find((r) => r.id === 'msg:imessage:4811')!;
  assert.equal(mine.app, 'Messages');
  assert.equal(mine.conversation, '+15035550101');
  assert.equal(mine.conversation_name, 'Sam');
  assert.equal(mine.is_group, false);
  assert.equal(mine.from_me, true);
  assert.equal(mine.native_id, 'imessage:4811');
  assert.equal(new Date(mine.at!).toISOString(), at);

  const section = examplesSection([mine, rows.find((r) => r.id === 'msg:whatsapp:9')!]);
  assert.match(
    section.text,
    /\[1\] Messages, to Sam, 9 Jun 2025: """yep on it, will send tonight"""/
  );
  assert.match(section.text, /\[2\] WhatsApp, in the group Paddlers, 9 Jun 2025: /);
  assert.match(section.text, /cite it by its number/);
  assert.match(section.text, /never guess an app, a thread, a person or a date/);
  assert.deepEqual(
    section.cited.map((c) => [c.n, c.app, c.conversationName, c.group, c.fromMe, c.nativeId]),
    [
      [1, 'Messages', 'Sam', false, true, 'imessage:4811'],
      [2, 'WhatsApp', 'Paddlers', true, true, 'whatsapp:9']
    ]
  );
  assert.equal(
    sourceLine({ ...mine, conversation_name: null }),
    'Messages, a one-to-one chat, 9 Jun 2025'
  );
  await mem.close();
});

describe('the writing choice, written twice at once', () => {
  // Every write of the writing choice, against another write of the same value at once. The first
  // is held at its write, after anything it read, while the second lands; both must stay. Over a
  // throwaway memory; no source is read and no AI is called.
  before(emptyMemory);

  /** Runs `first` held at its write of the choice while `second` runs, then lets it go. */
  async function atOnce(first: () => Promise<unknown>, second: () => Promise<unknown>) {
    const hold = holdMethod(
      (await memory()).db,
      'query',
      (sql, params) => sql.startsWith('insert into settings') && params?.[0] === 'writing-choice'
    );
    try {
      const firstDone = first();
      await hold.held;
      await second();
      hold.release();
      await firstDone;
    } finally {
      hold.release();
      hold.restore();
    }
  }

  beforeEach(async () => {
    await (await memory()).resetGathered();
    await saveChoice({ study: true, corrections: [], edits: {}, feedback: [] });
  });

  const said = async () => {
    const c = await writingChoice();
    return [...c.corrections.map((x) => x.text), ...c.feedback.map((x) => x.what)].sort();
  };

  test('a correction removed and one added at once: the one removed goes, the new one stays', async () => {
    await addCorrection('note', 'Short lines, no greetings');
    const { id } = (await writingChoice()).corrections[0];
    await atOnce(
      () => removeCorrection(id),
      () => addCorrection('never', 'Never sign off with cheers')
    );
    assert.deepEqual(await said(), ['Never sign off with cheers']);
  });

  test('two removed at once both go, a correction and a "Not like me" note alike', async () => {
    await addCorrection('note', 'Short lines, no greetings');
    await notLikeMe({ what: 'Too stiff for a note' });
    await addCorrection('never', 'Never sign off with cheers');
    const c = await writingChoice();
    await atOnce(
      () => removeCorrection(c.corrections[0].id),
      () => removeCorrection(c.feedback[0].id)
    );
    assert.deepEqual(await said(), ['Never sign off with cheers']);
  });

  test('two parts of the guide edited at once both stay, and an empty edit clears only its part', async () => {
    await editGuide('spoken', 'Slow and warm');
    await atOnce(
      () => editGuide('overall', 'Warm and brief'),
      () => editGuide('texting', 'Lowercase, no full stops')
    );
    await atOnce(
      () => editGuide('spoken', ''),
      () => editGuide('long-form', 'Plain headings')
    );
    assert.deepEqual((await writingChoice()).edits, {
      overall: 'Warm and brief',
      texting: 'Lowercase, no full stops',
      'long-form': 'Plain headings'
    });
  });

  test('a guide edit and the study switched off at once both stay', async () => {
    await atOnce(
      () => editGuide('overall', 'Warm and brief'),
      () => setStudy(false)
    );
    const c = await writingChoice();
    assert.deepEqual(
      { study: c.study, edits: c.edits },
      {
        study: false,
        edits: { overall: 'Warm and brief' }
      }
    );
  });
});

describe('the first prompt of each session', () => {
  // The voice study keeps one first prompt per session, whatever the every-turn switch says: a
  // typed turn is read for topics and counts, never kept as the user's writing. Over a made-up home
  // and a fake embedder; every prompt is made up.
  before(emptyMemory);
  before(() => useEmbedder(apart));

  const SESSIONS = {
    s1: [
      'Plan the kiln firing schedule for Friday morning',
      'Now add a second firing for the glaze tests',
      'Move the bisque load to the smaller kiln please'
    ],
    s2: [
      'Draft the studio newsletter for the March market',
      'Make the opening line warmer and much shorter',
      'Add a note about the new mug colours at the end'
    ]
  };

  test('the voice study keeps one first prompt per session, whatever the turns switch says', async () => {
    const project = join(
      home,
      '.claude',
      'projects',
      `${home.replace(/[/.]/g, '-')}-code-tidewick`
    );
    mkdirSync(project, { recursive: true });
    const yesterday = new Date(Date.now() - 86_400_000);
    for (const [name, turns] of Object.entries(SESSIONS)) {
      const path = join(project, `${name}.jsonl`);
      const lines = turns.map((t) =>
        JSON.stringify({ type: 'user', entrypoint: 'cli', message: { role: 'user', content: t } })
      );
      writeFileSync(path, lines.join('\n') + '\n');
      utimesSync(path, yesterday, yesterday);
    }
    const access: AccessChoice = {
      aiReadsText: true,
      sources: { agents: true },
      folders: [],
      deep: {
        documents: false,
        searches: false,
        aiPrompts: true,
        aiTurns: true,
        fullDisk: false
      }
    };
    const mem = await memory();
    await mem.setSetting('access', access);
    await saveChoice({ study: true });

    await refreshCorpus();

    const prompts = (await mem.writingPieces())
      .filter((p) => p.id.startsWith('prompt:'))
      .map((p) => p.text)
      .sort();
    assert.deepEqual(prompts, [SESSIONS.s2[0], SESSIONS.s1[0]].sort());
  });
});

describe('the writing processor and a Forget during a refresh', () => {
  // The writing study's sent lines: the writing processor keeps what the user sent from the log,
  // guarded and scrubbed, and a refresh reads Messages through the log and counts what it kept.
  // A Forget that lands during a refresh, or during the watcher's own read of Messages, still takes
  // everything from its source. Over a made-up chat database, a made-up notes folder and a fake
  // embedder. Every name and address is made up.
  before(emptyMemory);
  before(() => useEmbedder(apart));

  const HOUR = 3_600_000;
  const DAY = 24 * HOUR;
  const daysBack = (n: number) => new Date(Date.now() - n * DAY);
  /**
   * Wednesday 25 November at 2 PM. A row whose sent line says "tonight" pins the clock here, so the
   * line reads the same at any hour the test runs. The sweep, a refresh and a Forget read their own
   * now, so the clock is pinned rather than passed in.
   */
  const NOW = new Date(2026, 10, 25, 14).getTime();
  const appleNs = (d: Date) =>
    BigInt(Math.floor(d.getTime() / 1000) - 978_307_200) * 1_000_000_000n;

  const ROBIN = 'robin@example.com';
  const CHAT_DB = join(home, 'Library', 'Messages', 'chat.db');
  const NOTES = join(home, 'Notes');

  /** Messages on or off; with folders, Documents is on and they are the picked places. */
  const access = (messages: boolean, folders: string[] = []): AccessChoice => ({
    aiReadsText: true,
    sources: {},
    folders,
    deep: {
      documents: folders.length > 0,
      searches: false,
      aiPrompts: false,
      fullDisk: false,
      messages
    }
  });

  /** A Messages database with one one-to-one chat with Robin. */
  function chatDb(): void {
    rmSync(CHAT_DB, { force: true });
    mkdirSync(join(home, 'Library', 'Messages'), { recursive: true });
    execFileSync('/usr/bin/sqlite3', [CHAT_DB], {
      input: `create table handle (ROWID integer primary key, id text);
  create table chat (ROWID integer primary key, chat_identifier text, display_name text, style integer);
  create table chat_message_join (chat_id integer, message_id integer);
  create table message (ROWID integer primary key, guid text, date integer, is_from_me integer, text text, attributedBody blob,
    handle_id integer, associated_message_type integer default 0, item_type integer default 0, thread_originator_guid text);
  insert into handle values (1, '${ROBIN}');
  insert into chat values (1, '${ROBIN}', null, 45);`
    });
  }

  function addMessage(row: number, at: Date, text: string, fromMe: boolean): void {
    execFileSync('/usr/bin/sqlite3', [CHAT_DB], {
      input: `insert into message (ROWID, date, is_from_me, text, handle_id) values (${row}, ${appleNs(at)}, ${fromMe ? 1 : 0}, '${text}', 1);
  insert into chat_message_join values (1, ${row});`
    });
  }

  const setStudy = (study: boolean) =>
    saveChoice({ study, corrections: [], edits: {}, feedback: [] });
  const setMessages = async (on: boolean) => (await memory()).setSetting('access', access(on));

  /** A picked folder with one note the user wrote, and Documents on. */
  async function writeNote(text: string): Promise<void> {
    rmSync(NOTES, { recursive: true, force: true });
    mkdirSync(NOTES, { recursive: true });
    writeFileSync(join(NOTES, 'orchard.md'), `# Orchard\n\n${text}\n`);
    await (await memory()).setSetting('access', access(true, [NOTES]));
  }

  async function kept(): Promise<string[]> {
    return (await (await memory()).writingPieces()).map((p) => p.text).sort();
  }

  beforeEach(async () => {
    const mem = await memory();
    await mem.db.query('delete from events');
    await mem.db.query('delete from guardrails');
    await mem.clearWriting();
    await mem.setSetting('sources', {});
    await mem.setSetting('processors', {});
    await mem.db.query(`delete from settings where key = 'writing-state'`);
    await setMessages(true);
    await setStudy(true);
    chatDb();
  });

  test('only the lines the user sent are kept, not the ones sent to them', async () => {
    addMessage(1, daysBack(30), 'See you at the harbor walk on Sunday', true);
    addMessage(2, daysBack(29), 'Sounds good, I will bring the kite', false);
    await refreshCorpus();
    assert.deepEqual(await kept(), ['See you at the harbor walk on Sunday']);
  });

  test('a kept line has its links and email addresses taken out', async () => {
    addMessage(
      1,
      daysBack(5),
      'Send it to sam@example.com or see https://plans.example/trip',
      true
    );
    await refreshCorpus();
    assert.deepEqual(await kept(), ['Send it to [email] or see [link]']);
  });

  test('forgetting the study resets the processor, so turning it on again keeps the year again', async () => {
    addMessage(1, daysBack(200), 'The garden needs water before the trip', true);
    await refreshCorpus();
    assert.notEqual(await processorCursor(WRITING_PROCESSOR), null);
    await setStudy(false);
    await forgetState();
    assert.equal(await processorCursor(WRITING_PROCESSOR), null);
    assert.deepEqual(await kept(), []);
    await setStudy(true);
    await refreshCorpus();
    assert.deepEqual(await kept(), ['The garden needs water before the trip']);
  });

  test('the writing processor runs only with the study and Messages both on', async () => {
    const now = new Date();
    assert.equal(await writingMessages.active(now), true);
    await setStudy(false);
    assert.equal(await writingMessages.active(now), false);
    await setStudy(true);
    await setMessages(false);
    assert.equal(await writingMessages.active(now), false);
  });

  test('a refresh counts the sent lines the writing processor read and kept', async () => {
    addMessage(1, daysBack(3), 'Running late, start without me please', true);
    addMessage(2, daysBack(2), 'Thanks for the map you drew', true);
    addMessage(3, daysBack(1), 'No rush at all', false);
    const last = await refreshCorpus();
    assert.equal(last?.read, 2);
    assert.equal(last?.kept, 2);
  });

  test('a line sent while the log was paused is never studied', async () => {
    addMessage(1, daysBack(20), 'Before the break I said this', true);
    await setStudy(false);
    await readSource(messagesSource, { now: new Date(), processors: [] });
    // A breather: the line is sent, and the cursor moves past it without logging it.
    addMessage(2, daysBack(10), 'During the break I said this', true);
    await jumpSource(messagesSource, { now: new Date() });
    addMessage(3, daysBack(5), 'After the break I said this', true);
    await setStudy(true);
    await refreshCorpus();
    assert.deepEqual(await kept(), ['After the break I said this', 'Before the break I said this']);
  });

  const RACES: { kind: SourceKind; source: string; write: () => Promise<void>; marker: string }[] =
    [
      {
        kind: 'messages',
        source: 'messages',
        write: async () =>
          addMessage(1, daysBack(4), 'The ferry leaves at seven so pack the bags tonight', true),
        marker: 'ferry'
      },
      {
        kind: 'files',
        source: 'documents',
        write: () =>
          writeNote(
            'We planted the pear trees along the north wall this spring. The soil there drains well, and the trees get the morning sun before the heat of the day. Next year we will add a row of plums behind them, and a bench by the gate.'
          ),
        marker: 'pear trees'
      }
    ];

  // A timeout, so a refresh and a Forget waiting on each other fail the test instead of hanging it.
  for (const race of RACES)
    test(
      `a Forget of ${race.kind} during a refresh leaves none of its writing and no place to resume`,
      { timeout: 20_000 },
      async (t) => {
        t.mock.timers.enable({ apis: ['Date'], now: NOW });
        await race.write();
        const { held, release } = holdAt(race.marker, apart);
        try {
          const reading = refreshCorpus();
          await held;
          const forgetting = forget(race.kind);
          // Forget may finish while the refresh is held, or wait for it; either way, then let it go.
          await Promise.race([forgetting, delay(1_000)]);
          release();
          await Promise.all([reading, forgetting]);
        } finally {
          useEmbedder(apart);
        }
        // Both at once, so a failure shows each way the refresh undid the Forget.
        const left = {
          writing: [...(await (await memory()).writingIds(race.source))],
          files: (await writingState()).files
        };
        assert.deepEqual(left, { writing: [], files: {} });
      }
    );

  test(
    'a refresh that fails does not hold up or fail the Forget after it',
    { timeout: 20_000 },
    async () => {
      await RACES[1].write();
      useEmbedder(async () => {
        throw new Error('the embedder stopped');
      });
      try {
        await assert.rejects(refreshCorpus(), /the embedder stopped/);
      } finally {
        useEmbedder(apart);
      }
      await forget('files');
      assert.deepEqual((await writingState()).files, {});
    }
  );

  const setWatching = async (on: boolean) =>
    (await memory()).setSetting('watch', { on, pausedUntil: null, aiSort: false });

  /** What Uuli holds from Messages: the log's events, the day's moments and the sent lines kept. */
  async function heldFromMessages() {
    const mem = await memory();
    const moments = await mem.db.query<{ n: number }>(
      `select count(*)::int as n from moments where source = 'messages'`
    );
    return {
      events: (await mem.events({ sources: ['messages'] })).length,
      moments: moments.rows[0]?.n ?? 0,
      writing: [...(await mem.writingIds('messages'))]
    };
  }

  /**
   * Holds the watcher's sweep right after it checks which messages the log holds, until `release`
   * is called: the step between that check and the door writing what it read again. `memory()`
   * hands out a new wrapper each call, so the check is held on the class every wrapper shares.
   */
  function holdAfterLogCheck(): { held: Promise<void>; release: () => void; restore: () => void } {
    const check = Memory.prototype.loggedIds;
    let reached!: () => void;
    let release!: () => void;
    const held = new Promise<void>((r) => (reached = r));
    const released = new Promise<void>((r) => (release = r));
    Memory.prototype.loggedIds = async function (this: import('@uuli/memory').Memory, ids) {
      const logged = await check.call(this, ids);
      if (logged.size > 0) {
        reached();
        await released;
      }
      return logged;
    };
    return { held, release, restore: () => (Memory.prototype.loggedIds = check) };
  }

  const FERRY = 'The ferry leaves at seven so pack the bags tonight';

  test(
    'a Forget of Messages while the watcher keeps a sent line leaves none of it',
    { timeout: 20_000 },
    async (t) => {
      t.mock.timers.enable({ apis: ['Date'], now: NOW });
      await setWatching(true);
      addMessage(1, new Date(Date.now() - 5 * HOUR), FERRY, true);
      const { held, release } = holdAt('ferry', apart);
      try {
        const sweeping = sweepNow();
        await held;
        const forgetting = forget('messages');
        await Promise.race([forgetting, delay(1_000)]);
        release();
        await Promise.all([sweeping, forgetting]);
      } finally {
        useEmbedder(apart);
        await setWatching(false);
      }
      assert.deepEqual(await heldFromMessages(), { events: 0, moments: 0, writing: [] });
    }
  );

  test(
    'a Forget of Messages while the watcher reads old messages again leaves none of them',
    { timeout: 20_000 },
    async (t) => {
      t.mock.timers.enable({ apis: ['Date'], now: NOW });
      await setWatching(true);
      // Read and noted with the study off, so turning it on makes the next sweep read them again.
      await setStudy(false);
      addMessage(1, new Date(Date.now() - 5 * HOUR), FERRY, true);
      await sweepNow();
      await setStudy(true);
      const { held, release, restore } = holdAfterLogCheck();
      try {
        const sweeping = sweepNow();
        await held;
        const forgetting = forget('messages');
        await Promise.race([forgetting, delay(1_000)]);
        release();
        await Promise.all([sweeping, forgetting]);
      } finally {
        restore();
        await setWatching(false);
      }
      assert.deepEqual(await heldFromMessages(), { events: 0, moments: 0, writing: [] });
    }
  );

  test(
    'a read that fails in the log turn does not hold up or fail the Forget after it',
    { timeout: 20_000 },
    async (t) => {
      t.mock.timers.enable({ apis: ['Date'], now: NOW });
      addMessage(1, daysBack(4), FERRY, true);
      await readSource(messagesSource, { now: new Date(), processors: [] });
      // The door throws inside the turn: this source's one event names another source.
      const stray: Source = {
        id: 'messages',
        reads: 'one event that names another source',
        runs: { everyMinutes: 2 },
        async *read() {
          const at = new Date().toISOString();
          yield {
            id: 'browser:1',
            at,
            seen: at,
            source: 'browser',
            kind: 'visit',
            handles: [],
            body: {}
          };
        }
      };
      assert.equal((await readSource(stray, { now: new Date(), processors: [] })).phase, 'error');
      assert.equal((await forget('messages')).events, 1);
    }
  );
});

describe('the voice guide and Not like me, around a Forget', () => {
  // The voice guide and "Not like me" save the writing state after reading it. A Forget or a
  // refresh that saves it in between is not saved over: the place a Forget cleared stays clear,
  // and a refresh's place and a new guide are both kept. Over a made-up notes folder, a fake
  // embedder and a stand-in for the user's AI. Every name is made up.
  before(emptyMemory);

  // While this file exists the stand-in AI fails, as an AI that cannot answer does.
  const AI_FAILS = join(dir, 'ai-fails');
  const GUIDE = { overall: 'Plain and short.', registers: [] };
  // The stand-in is installed here, not at load, so the blocks above never reach it; this block
  // runs last.
  let agent: ReturnType<typeof standInAgent>['agent'];
  before(() => {
    ({ agent } = standInAgent(
      dir,
      `fs.existsSync(${JSON.stringify(AI_FAILS)}) ? process.exit(1) : ${JSON.stringify(GUIDE)}`
    ));
    useEmbedder(apart);
  });

  const NOTES = join(home, 'Notes');

  /** The orchard note, plus three more, one piece each: enough that their register has a profile. */
  function writeNotes(orchard: string): void {
    const notes = {
      'orchard.md': orchard,
      'plums.md': 'Next year we will add a row of plums behind the pears, and a bench by the gate.',
      'apple.md':
        'The old apple by the shed needs a hard prune in winter, or it keeps dropping small fruit.',
      'cider.md':
        'We keep the windfalls for the neighbours, who make a cider better than it has any right to be.'
    };
    for (const [name, text] of Object.entries(notes)) writeFileSync(join(NOTES, name), `${text}\n`);
  }

  /** Starts `step`, lands a Forget of files while it is held, then lets it go. */
  async function forgetWhileHeld(
    hold: { held: Promise<void>; release: () => void; restore: () => void },
    step: () => Promise<unknown>
  ): Promise<void> {
    try {
      const stepping = step();
      await hold.held;
      const forgetting = forget('files');
      // The Forget may finish while the step is held, or wait for it; either way, then let it go.
      await Promise.race([forgetting, delay(1_000)]);
      hold.release();
      await Promise.all([stepping, forgetting]);
    } finally {
      hold.restore();
    }
  }

  beforeEach(async () => {
    const mem = await memory();
    await mem.clearWriting();
    await mem.db.query(`delete from settings where key = 'writing-state'`);
    rmSync(AI_FAILS, { force: true });
    rmSync(NOTES, { recursive: true, force: true });
    mkdirSync(NOTES, { recursive: true });
    writeNotes(
      'We planted the pear trees along the north wall this spring, five of them in a straight row.'
    );
    await mem.setSetting('access', {
      aiReadsText: true,
      sources: {},
      folders: [NOTES],
      agent,
      deep: { documents: true, searches: false, aiPrompts: false, fullDisk: false, messages: false }
    });
    await saveChoice({ study: true, corrections: [], edits: {}, feedback: [] });
    // The note is read, so the state holds its place and a profile to write the guide from.
    await refreshCorpus();
    const state = await writingState();
    assert.equal(Object.keys(state.files).length, 4);
    assert.notDeepEqual(state.profile?.registers ?? {}, {});
  });

  // Timeouts, so a step and a Forget waiting on each other fail the test instead of hanging it.
  test(
    'a Forget during "Not like me" keeps the place it cleared',
    { timeout: 20_000 },
    async () => {
      await saveState({ ...(await writingState()), guide: { at: '', ...GUIDE, sample: {} } });
      await forgetWhileHeld(
        holdStateSave(() => true),
        () => notLikeMe({ what: 'Too formal for a note' })
      );
      assert.deepEqual((await writingState()).files, {});
    }
  );

  test('a Forget as the guide starts keeps the place it cleared', { timeout: 20_000 }, async () => {
    await forgetWhileHeld(
      holdStateSave((s) => s.working === 'guide'),
      () => writeGuide()
    );
    assert.deepEqual((await writingState()).files, {});
  });

  test(
    'a Forget as the guide is kept keeps the place it cleared, and the guide',
    { timeout: 20_000 },
    async () => {
      await forgetWhileHeld(
        holdStateSave((s) => s.guide !== undefined),
        () => writeGuide()
      );
      const state = await writingState();
      assert.deepEqual(
        { files: state.files, guide: state.guide?.overall },
        {
          files: {},
          guide: GUIDE.overall
        }
      );
    }
  );

  test(
    'a Forget as a guide the AI could not write is given up keeps the place it cleared',
    { timeout: 20_000 },
    async () => {
      writeFileSync(AI_FAILS, '');
      await forgetWhileHeld(
        holdStateSave((s) => s.working === null && s.guide === undefined),
        () => writeGuide()
      );
      assert.deepEqual((await writingState()).files, {});
    }
  );

  test(
    'a guide written while a refresh reads is kept, with the place the refresh reached',
    { timeout: 20_000 },
    async () => {
      writeNotes(
        'The quince by the gate finally fruited this year, three of them, small and hard.'
      );
      const before = (await writingState()).refreshedAt;
      const { held, release } = holdAt('quince', apart);
      let written: string | undefined;
      try {
        const reading = refreshCorpus();
        await held;
        const guiding = writeGuide();
        // The guide may be written while the refresh is held, or wait for it; then let it go.
        await Promise.race([guiding, delay(1_000)]);
        release();
        written = (await Promise.all([reading, guiding]))[1]?.overall;
      } finally {
        useEmbedder(apart);
      }
      const state = await writingState();
      assert.deepEqual(
        { written, kept: state.guide?.overall, refreshed: state.refreshedAt !== before },
        { written: GUIDE.overall, kept: GUIDE.overall, refreshed: true }
      );
    }
  );
});
