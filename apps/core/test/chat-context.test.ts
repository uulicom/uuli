// What a chat sends its AI, and what it keeps of a turn, through `say` and `chatPrompt`. One
// throwaway memory and a stand-in AI. Every person, message and page here is made up.
import assert from 'node:assert/strict';
import { seedBeliefs } from './claims-seed.ts';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, beforeEach, describe, mock, test } from 'node:test';
import type { AccessChoice } from '@uuli/contract';
import { useEmbedder, useReactor } from '@uuli/models';
import type { CliRun } from '../src/lib/server/ai/run.ts';
import { type FakeAnswer, fakeCli, isTitleRequest } from './fake-cli.ts';
import { emptyMemory, useThrowawayHome } from './home.ts';
import type { ReactionConfig, ReactionScores } from '@uuli/models';
import { axis } from './fake-embed.ts';

const root = useThrowawayHome('chat-context', { closeMemory: true });

// Every text points the same way, so everything stored is nearest to any question.
const SAME = axis(0);
const same = async (texts: string[]) => texts.map(() => SAME);
before(() => useEmbedder(same));
after(() => useEmbedder(null));

const { Memory, memory } = await import('@uuli/memory');
const { useCliRunner } = await import('../src/lib/server/ai/run.ts');
const { toolThrough } = await import('./tool-notes.ts');
const { chatPrompt } = await import('../src/lib/server/ask.ts');
const { createChat, getChat, say, sendNow, stopAnswer, waiting } =
  await import('../src/lib/server/chats.ts');
const { HELD_LINE } = await import('../src/lib/server/gate/index.ts');
const { STAND_IN_RULE } = await import('../src/lib/server/gate/stand-ins.ts');
const { EARLIER_ANSWERS_RULE } = await import('../src/lib/server/chat/history.ts');
const { HEADINGS } = await import('../src/lib/server/recall/prompt.ts');
const { cannotSee } = await import('../src/lib/cannot-see.ts');
const { here } = await import('../src/lib/server/words.ts');
const chatRoute = await import('../src/routes/api/chats/[id]/+server.ts');
const { topicsDefault, topicsOn } = await import('./topics-on.ts');
const R = await import('../src/lib/server/reactions/index.ts');
const { restoreReaction, takeBackReaction } = await import('../src/lib/server/chats.ts');

const mem = await memory();
const db = mem.db;

/** How the stand-in AI answers the next question; each row sets its own. */
let reply: (run: CliRun) => FakeAnswer | Promise<FakeAnswer> = () => ({ text: 'Fine.' });
/** The prompt of every question the chat asked its AI, in order. */
let asked: string[] = [];
const fake = fakeCli((run) => {
  // Not a question (the app's own help, read once): answer at once.
  if (!run.args.includes('-p')) return { stdout: '' };
  if (isTitleRequest(run)) return { value: { title: 'Weekend plans' } };
  asked.push(run.input);
  return reply(run);
});

describe('what a chat sends its AI and keeps of a turn', () => {
  before(async () => {
    useCliRunner(fake.runner);
    // Reactions are tested in their own block of this file: here every line gets none.
    useReactor(async () => null);
    const agent = { cli: 'claude' as const, profileDir: join(root, 'profile') };
    mkdirSync(agent.profileDir, { recursive: true });
    await mem.setSetting('access', {
      aiReadsText: true,
      sources: {},
      folders: [],
      agent
    } satisfies AccessChoice);
  });
  after(() => useCliRunner(null));

  beforeEach(async () => {
    for (const t of ['moments', 'keepers', 'chat_messages', 'chats', 'app_history'])
      await db.query(`delete from ${t}`);
    await db.query(`delete from guardrails where not builtin`);
    reply = () => ({ text: 'Fine.' });
    asked = [];
  });

  test('answering a restored question creates one separate Plan turn without replaying permissions', async () => {
    const { saveQuestion, restoreQuestions } = await import('../src/lib/server/ai/recovery.ts');
    const { permitAsks } = await import('../src/lib/server/ai/permits.ts');
    const { currentTarget } = await import('../src/lib/server/chat-context.ts');
    const { POST } = await import('../src/routes/api/permits/[id]/+server.ts');
    const { id } = await createChat({});
    const line = crypto.randomUUID();
    await db.query(
      "insert into chat_messages (id,chat_id,role,text) values ($1,$2,'you','Choose a colour')",
      [line, id]
    );
    await saveQuestion(line, id, 'Claude', [
      { id: 'hidden', question: 'Which shade of blue?', multiple: false, choices: [] }
    ]);
    await restoreQuestions();
    const card = permitAsks().find((c) => c.chat === id && c.recovered)!;
    assert.ok(card);
    const submit = (body: object) =>
      POST({
        params: { id: card.id },
        request: new Request('http://localhost/api/permits/' + card.id, {
          method: 'POST',
          body: JSON.stringify({
            code: card.code,
            chat: id,
            allow: true,
            selection: [['Sky blue']],
            ...body
          })
        })
      } as Parameters<typeof POST>[0]);
    await assert.rejects(submit({ remember: true }), { status: 400 });
    await assert.rejects(submit({ chat: 'another' }), { status: 409 });
    await assert.rejects(submit({ selection: [[]] }), { status: 409 });
    assert.equal(asked.length, 0);
    let mode;
    reply = () => {
      mode = currentTarget()?.mode;
      return { text: 'Sky blue selected.' };
    };
    assert.equal((await submit({})).status, 200);
    await assert.rejects(submit({}), { status: 409 });
    for (let i = 0; i < 400 && waiting(id).thinking; i++)
      await new Promise((r) => setTimeout(r, 10));
    assert.equal(waiting(id).thinking, false);
    assert.equal(asked.length, 1);
    assert.equal(mode, 'plan');
    assert.match(asked[0], /Which shade of blue/);
    assert.match(asked[0], /Sky blue/);
    assert.ok(!asked[0].includes(card.code));
    const lines = (await getChat(id))!.messages.filter((m) => m.role === 'you');
    assert.equal(lines.length, 2);
    assert.doesNotMatch(lines[1].text, /Which shade/);
    assert.match(lines[1].text, /Sky blue/);
  });

  test('only the managed trigger is marked and outgoing receipts never enter the next model prompt', async () => {
    const { id } = await createChat({});
    const handoff = {
      direction: 'incoming' as const,
      taskId: 't',
      runId: 'r',
      stageId: 'build',
      stageName: 'Build',
      attempt: 1,
      toAgent: { id: 'builder', name: 'Byte', icon: '' },
      prompt: 'Orchard opening brief'
    };
    const first = await say(id, 'Run the orchard check.', { internalPrompt: true, handoff });
    assert.ok(first);
    const { developerThread } = await import('../src/lib/server/ai/developer-thread.ts');
    let reused = false;
    const open = (through?: string) =>
      developerThread(
        id,
        ['orchard'],
        through,
        first.reply.id,
        'date\n\nhistory\n\nQuestion: check',
        'history',
        () => true,
        () => {
          reused = true;
        }
      );
    const provider = '12345678-1234-4234-8234-123456789012';
    const original = await open();
    original.accept(provider);
    await original.finish();
    await db.query(
      `insert into chat_messages(id,chat_id,role,text,trail,others_read)
      values('out',$1,'uuli','hidden orchard receipt','{"handoff":{"direction":"outgoing"}}',false)`,
      [id]
    );
    const second = await say(id, 'What changed in the orchard?');
    const through = second?.reply.trail?.contextReport?.through;
    assert.equal(through, first.reply.id);
    const next = await open(through);
    assert.equal(next.resume, provider);
    next.accept(provider);
    assert.equal(reused, true);
    const messages = (await getChat(id))!.messages;
    assert.equal(
      messages.find((m) => m.text === 'Run the orchard check.')?.trail?.internalPrompt,
      true
    );
    assert.ok(
      !messages.find((m) => m.text === 'What changed in the orchard?')?.trail?.internalPrompt
    );
    assert.match(asked.at(-1)!, /Orchard opening brief/);
    assert.doesNotMatch(asked.at(-1)!, /hidden orchard receipt/);
  });

  const you = (text: string) => ({ role: 'you' as const, text });
  const uuli = (text: string) => ({ role: 'uuli' as const, text });

  /** A rule of the user's own that keeps a word out of every answer, by keyword only. */
  async function neverSay(phrase: string): Promise<void> {
    // Saved with no vector, so it matches by keyword only: every text here points one way.
    await mem.saveGuardrail({
      id: `g-${phrase}`,
      kind: 'never_say',
      phrase,
      builtin: false,
      enabled: true
    });
  }

  /** POST to the chat route, as the page sends a line. */
  const post = (id: string, body: object) =>
    chatRoute.POST({
      params: { id },
      request: new Request(`http://127.0.0.1/api/chats/${id}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body)
      })
    } as Parameters<typeof chatRoute.POST>[0]);

  async function until(ok: () => boolean): Promise<void> {
    for (let i = 0; i < 400 && !ok(); i++) await new Promise((r) => setTimeout(r, 5));
    assert.ok(ok(), 'waited too long');
  }

  const APP_QUESTION = 'how much time did I spend in apps this week?';

  test('chat history keeps whole sentences including access codes', async () => {
    await neverSay('futsal');
    const history = [
      you('I play futsal on Tuesdays. The side gate code is 2580.'),
      uuli('The gate code is 2580.\nThe bread is a Saturday thing.'),
      you('And the bread?'),
      uuli('You bake on Saturdays.')
    ];

    const built = await chatPrompt({ question: 'What else do I do?', history });

    assert.doesNotMatch(built.system, /2580/);
    assert.match(built.text, /They said: I play futsal on Tuesdays/);
    assert.match(built.text, /The gate code is 2580/);
    assert.match(built.text, /Uuli said, not a source: You bake on Saturdays\./);
    assert.ok(!built.system.includes(HELD_LINE));
    // The question being asked goes as typed.
    const asking = await chatPrompt({ question: 'Do I still play futsal?', history });
    assert.match(asking.text, /Question: Do I still play futsal\?/);
  });

  test('Claude inherits the earlier providers and write outcomes without private receipts', async () => {
    const { id } = await createChat({});
    const first = { confirmed: true, ref: 'hidden-ref', prompt: 'hidden-digest' };
    const rows = [
      ['you', 'Post the garden plan.', { connectorWrites: { a: first } }],
      ['uuli', 'Posted it.', { steps: [{ kind: 'ask', provider: 'codex' }] }],
      ['you', 'Check for a duplicate.', null],
      ['uuli', 'I found one copy.', { steps: [{ kind: 'ask', provider: 'codex' }] }],
      ['you', 'Send the reminder.', { connectorWrites: { b: { target: 'hidden-target' } } }],
      ['uuli', 'I lost the connection.', { steps: [{ kind: 'ask', provider: 'grok' }] }],
      ['you', 'Any update?', null],
      ['uuli', 'Nothing was sent.', { steps: [{ kind: 'ask', provider: 'claude' }] }]
    ];
    for (const [i, [role, text, trail]] of rows.entries()) {
      await db.query(
        "insert into chat_messages(id,chat_id,role,text,trail,created_at) values ($1,$2,$3,$4,$5::jsonb,now() - $6::int * interval '1 minute')",
        ['history-' + i, id, role, text, JSON.stringify(trail), rows.length - i]
      );
    }
    let system = '';
    reply = (run) => {
      system = run.chatInput?.system ?? run.args[run.args.indexOf('--system-prompt') + 1] ?? '';
      return { text: 'Here is the recap.' };
    };
    await say(id, 'What happened in this chat?');
    assert.match(system, /answering for Uuli now is Claude/);
    assert.ok(system.includes(EARLIER_ANSWERS_RULE));
    assert.match(asked[0], /\[Request 1\] They said: Post the garden plan/);
    assert.match(asked[0], /Uuli via Codex said, not a source: Posted it\./);
    assert.match(asked[0], /Uuli via Codex said, not a source: I found one copy/);
    assert.match(asked[0], /Uuli via Grok Build said, not a source: I lost the connection/);
    assert.match(asked[0], /Uuli via Claude said, not a source: Nothing was sent/);
    assert.match(system, /Request 1: 1 confirmed, 0 unconfirmed/);
    assert.match(system, /Request 5: 0 confirmed, 1 unconfirmed/);
    assert.doesNotMatch(system, /Request 3:/);
    assert.doesNotMatch(
      system + asked[0] + JSON.stringify(await getChat(id)),
      /hidden-|connectorWrites/
    );
  });

  test('follow-up edits use the full earlier draft', async () => {
    const { id } = await createChat({});
    const DRAFT =
      '**Note to Ines:**\n\n> Hi Ines, thanks for covering the gate. Sorry I was late this morning. The payroll PIN is 4471.\n\nCopy it and send it yourself.';
    let system = '';
    reply = (run) => {
      if (asked.length === 1) return { text: DRAFT };
      system = run.chatInput?.system ?? run.args[run.args.indexOf('--system-prompt') + 1] ?? '';
      // The second answer quotes its own first draft and changes it.
      const kept = /> (Hi Ines[^\n]*?late this morning\.)/.exec(run.input)?.[1] ?? 'not seen';
      return { text: `Here it is without that line:\n\n> ${kept}` };
    };
    await say(
      id,
      'Write a note to Ines thanking her for covering the gate, and say why I was late.'
    );
    await say(id, 'the note to Ines says too much, fix it');

    assert.equal(asked.length, 2);
    const second = asked[1];
    // The first answer is there as written, the code in it masked.
    assert.match(second, /Uuli via Claude said, not a source: \*\*Note to Ines:\*\*/);
    assert.match(
      second,
      /> Hi Ines, thanks for covering the gate\. Sorry I was late this morning\. The payroll PIN is 4471\./
    );
    assert.match(second, /Copy it and send it yourself\./);
    assert.match(second, /4471/);
    // The AI is told the chat is this one and that its own earlier piece is its to change.
    assert.ok(system.includes(EARLIER_ANSWERS_RULE));
    const found = await getChat(id);
    const last = found!.messages.at(-1)!;
    assert.equal(last.role, 'uuli');
    assert.match(
      last.text,
      /> Hi Ines, thanks for covering the gate\. Sorry I was late this morning\./
    );
    assert.doesNotMatch(last.text, /not seen|4471/);
  });

  test('a chat with nothing held back says nothing about holding back', async () => {
    const built = await chatPrompt({
      question: 'What else do I do?',
      history: [you('And the bread?'), uuli('You bake on Saturdays.')]
    });

    assert.ok(!built.system.includes(HELD_LINE));
  });

  test("a built-in category never holds the user's own earlier line, figures and all", async () => {
    const built = await chatPrompt({
      question: 'How much more do I need?',
      history: [you('Lee wants a loan of 300, and I have 640 put by of 1,100'), uuli('Noted.')]
    });

    assert.match(built.text, /They said: Lee wants a loan of 300, and I have 640 put by of 1,100/);
    assert.ok(!built.system.includes(HELD_LINE));
    assert.match(built.system, /figures and sums included/);
  });

  test('list context includes the full item', async () => {
    await topicsOn(mem, ['health']);
    await db.query(
      `insert into keepers (id, kind, title, found, confidence) values
         ('k-surgery', 'promise', 'Ring the surgery in the morning', now(), 'heard'),
         ('k-code', 'promise', 'Give Sam the gate code 4471', now(), 'heard')`
    );
    try {
      const built = await chatPrompt({ question: 'What have I promised people?' });
      // A built-in topic holds nothing: the AI applies it to what it writes for someone.
      assert.match(built.text, /Ring the surgery in the morning/);
      // A random fence name can contain the four digits. Check all prompt content.
      assert.match(built.text, /Give Sam the gate code 4471/);
      assert.ok(!built.system.includes(HELD_LINE));
    } finally {
      await topicsDefault(mem);
    }
  });

  test('what the user told Uuli and asked it to remember passes the built-in categories', async () => {
    await seedBeliefs([
      {
        id: 'you:bloods',
        statement: 'My blood test moved to Friday',
        about: [],
        kind: 'trait',
        confidence: 'high',
        status: 'confirmed',
        evidence: [],
        since: '2026-12-01T00:00:00.000Z',
        lastConfirmed: '2026-12-01T00:00:00.000Z',
        receipts: [],
        by: 'you'
      }
    ]);
    await db.query(
      `insert into keepers (id, kind, title, title_by, found, confidence) values
         ('k-kids', 'remember', 'Matt has the kids Tuesday and Thursday nights', 'you', now(), 'confirmed')`
    );
    try {
      const built = await chatPrompt({ question: 'What have I asked you to remember?' });
      assert.match(built.text, /My blood test moved to Friday/);
      assert.match(built.text, /Matt has the kids Tuesday and Thursday nights/);
      assert.deepEqual(built.withheld, []);
    } finally {
      await db.query(`delete from claims where handle = 'you:bloods'`);
    }
  });

  test('history keeps earlier codes and applies topics as instructions', async () => {
    const { id } = await createChat({});
    await say(id, 'I play futsal on Tuesdays');
    // A preexisting local line, saved before direct input screening.
    await db.query("insert into chat_messages (id,chat_id,role,text) values ($1,$2,'you',$3)", [
      crypto.randomUUID(),
      id,
      'The side gate code is 2580'
    ]);
    await neverSay('futsal');

    const said = await say(id, 'What else do I do?');

    assert.equal(asked.length, 2);
    assert.match(asked[1], /They said: I play futsal on Tuesdays/);
    assert.match(asked[1], /2580/);
    assert.deepEqual(said?.reply.held, []);
    assert.equal(said?.reply.failed, false);
  });

  test('an answer the AI never gave is kept as failed, left out of the next prompt, and the route returns it', async () => {
    const { id } = await createChat({});
    reply = () => ({ code: 1 });

    const res = await post(id, { text: 'What is on Saturday?' });

    assert.equal(res.status, 200);
    const failed = (
      (await res.json()) as {
        reply: { text: string; failed: boolean; trail: { claudeStop: string } };
      }
    ).reply;
    assert.equal(failed.failed, true);
    assert.equal(failed.trail.claudeStop, 'claude-stopped');
    assert.match(failed.text, /Claude stopped before finishing/);
    reply = () => ({ text: 'The market at 9.' });
    await say(id, 'And Sunday?');
    assert.ok(!asked[1].includes(failed.text), 'the failed line is not conversation');
    assert.match(asked[1], /They said: What is on Saturday\?/);
  });

  test('a turn whose context rules cannot be read is kept as failed, and the route answers 200', async () => {
    const { id } = await createChat({});
    const rules = mock.method(Memory.prototype, 'guardrails', async () => {
      throw new Error('rules unavailable');
    });
    try {
      const res = await post(id, { text: 'What is on Saturday?' });

      assert.equal(res.status, 200);
      const row = ((await res.json()) as { reply: { failed: boolean } }).reply;
      assert.equal(row.failed, true);
    } finally {
      rules.mock.restore();
    }
    assert.equal(asked.length, 0, 'nothing was asked of the AI');
    const kept = (await getChat(id))!.messages.filter((m) => m.role === 'uuli');
    assert.deepEqual(
      kept.map((m) => m.failed),
      [true]
    );
  });

  test('a queued line sees the preceding question and answer and can verify their app time', async () => {
    const { id } = await createChat({});
    let release: () => void = () => {};
    const end = new Date(Date.now() - 60_000);
    const start = new Date(end.getTime() - 150 * 60_000);
    await db.query(
      'insert into app_history (id, start_at, end_at, bundle, app) values ($1, $2, $3, $4, $5)',
      ['queued-warp', start, end, 'dev.warp.Warp-Stable', 'Warp']
    );
    let evidence = '';
    reply = async (run) => {
      if (asked.length === 1)
        return new Promise(
          (done) => (release = () => done({ text: 'About 2h 30m, mostly in Warp.' }))
        );
      evidence = await toolThrough(run, 'app_time', { everything: true });
      return { text: 'Yes.' };
    };
    const first = say(id, APP_QUESTION);
    await until(() => asked.length === 1);
    const waits = say(id, 'are you sure?');
    release();
    await Promise.all([first, waits]);

    assert.equal(asked.length, 2);
    assert.ok(asked[1].includes(APP_QUESTION), 'the question still identifies the period to check');
    assert.match(evidence, /Their app time/);
    assert.match(evidence, /Warp/);
    assert.match(asked[1], /Uuli via Claude said, not a source: About 2h 30m, mostly in Warp\./);
  });

  test('lines joined by Send now get one answer, and nothing is kept as failed', async () => {
    const { id } = await createChat({});
    reply = (run) =>
      asked.length === 1
        ? new Promise((done) =>
            run.signal?.addEventListener('abort', () => done({ code: 143 }), { once: true })
          )
        : { text: 'Keep the morning free and plan the afternoon.' };
    const first = say(id, 'Plan my Saturday');
    await until(() => asked.length === 1);
    const more = say(id, 'Keep the morning free');
    await until(() => waiting(id).queued.length === 1);
    assert.equal(sendNow(id), true);
    await Promise.all([first, more]);

    const answers = (await getChat(id))!.messages.filter((m) => m.role === 'uuli');
    assert.deepEqual(
      answers.map((m) => [m.text, m.failed]),
      [['Keep the morning free and plan the afternoon.', false]]
    );
  });

  test('recall is asked every user line within the history limit, not the last eight turns', async (t) => {
    // Keep the question on a weekday, away from midnight and the weekend boundary.
    t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 10, 18, 12) });
    const filler = Array.from({ length: 9 }, (_, i) => [
      you(`and item ${i}?`),
      uuli('Noted.')
    ]).flat();

    // A follow-up keeps the time the newest earlier line named, so the far line shows by the
    // window it sets: the question names none and takes the weekend from it.
    const built = await chatPrompt({
      question: 'and what about the shopping?',
      history: [you("what's on this weekend?"), uuli('Not much.'), ...filler]
    });

    assert.match(built.text, /The time asked about: this weekend/);
  });

  test('the newest draft goes back whole up to the draft limit', async () => {
    // Longer than one turn may be, within what the newest draft may be.
    const draft = 'Our studio opens on Saturday. '.repeat(100);

    const built = await chatPrompt({
      question: 'make it shorter',
      history: [you('write me a post about the studio opening'), uuli(draft)]
    });

    assert.ok(built.text.includes(draft));
  });

  test('a question about their email carries what Uuli cannot see, as every chat does', async () => {
    const built = await chatPrompt({ question: 'Did Sam email me about the invoice?' });

    assert.ok(built.system.includes(cannotSee(here)));
  });
});

describe('one turn at a time', () => {
  // A chat answers one turn at a time: what is sent while Uuli answers waits its turn and is
  // answered together; Send now stops the answer being written and one answer comes for all of it.
  // A stand-in AI that answers only when the test says so, and stops when told to.
  before(emptyMemory);

  /** Each question asked, and a way to answer the one still open. */
  let asked: string[] = [];
  let answerNext: (() => void)[] = [];
  let n = 0;
  const fake = fakeCli(
    (run) =>
      new Promise((resolve) => {
        // Not a question (the app's own help, read once): answer at once.
        if (!run.args.includes('-p')) return resolve({ stdout: '' });
        if (isTitleRequest(run)) return resolve({ value: { title: 'Weekend plans' } });
        asked.push(run.input);
        answerNext.push(() => resolve({ text: `Answer ${++n}` }));
        // Stopped by Send now.
        run.signal?.addEventListener('abort', () => resolve({ code: 143 }), { once: true });
      })
  );

  before(async () => {
    useCliRunner(fake.runner);
    // Reactions are tested in their own block of this file: here every line gets none.
    (await import('@uuli/models')).useReactor(async () => null);
    const agent = { cli: 'claude' as const, profileDir: join(root, 'profile') };
    mkdirSync(agent.profileDir, { recursive: true });
    await (
      await memory()
    ).setSetting('access', {
      aiReadsText: true,
      sources: {},
      folders: [],
      agent
    } satisfies AccessChoice);
  });
  after(() => useCliRunner(null));

  async function until(ok: () => boolean): Promise<void> {
    for (let i = 0; i < 400 && !ok(); i++) await new Promise((r) => setTimeout(r, 5));
    assert.ok(ok(), 'waited too long');
  }

  /** Answers the question asked last, once it has been asked. */
  async function answer(count: number): Promise<void> {
    await until(() => asked.length >= count);
    answerNext.at(-1)!();
  }

  const transcript = async (id: string) =>
    (await getChat(id))!.messages.map((m) => `${m.role}: ${m.text}`);

  test('what is sent while Uuli answers waits, then is answered once, after the answer', async () => {
    asked = [];
    answerNext = [];
    const { id } = await createChat({});
    const first = say(id, 'First');
    await until(() => asked.length === 1);
    const { activeChats } = await import('../src/lib/server/chats.ts');
    assert.ok(activeChats()[id]?.started);
    assert.doesNotMatch(JSON.stringify(activeChats()), /First/);
    const second = say(id, 'Second');
    const third = say(id, 'Third');
    await until(() => waiting(id).queued.length === 2);
    assert.equal(waiting(id).thinking, true);

    await answer(1);
    assert.equal((await first)?.reply.text, 'Answer 1');
    await answer(2);
    const [a, b] = await Promise.all([second, third]);
    assert.equal(a?.reply.id, b?.reply.id, 'one answer for both');
    assert.match(asked[1], /Second\n\nThird/);
    assert.equal(asked.length, 2, 'two questions for three messages');
    assert.deepEqual(await transcript(id), [
      'you: First',
      'uuli: Answer 1',
      'you: Second',
      'you: Third',
      'uuli: Answer 2'
    ]);
    assert.deepEqual(waiting(id), { thinking: false, queued: [] });
  });

  test('Send now stops the answer being written and one answer covers both', async () => {
    asked = [];
    answerNext = [];
    const { id } = await createChat({});
    const first = say(id, 'Plan my Saturday');
    await until(() => asked.length === 1);
    const more = say(id, 'Keep the morning free', { now: true });
    await answer(2);
    const [a, b] = await Promise.all([first, more]);
    assert.equal(a?.reply.id, b?.reply.id);
    assert.match(asked[1], /Plan my Saturday\n\nKeep the morning free/);
    const lines = await transcript(id);
    assert.deepEqual(lines.slice(0, 2), ['you: Plan my Saturday', 'you: Keep the morning free']);
    assert.equal(lines.filter((l) => l.startsWith('uuli:')).length, 1, 'only one answer');
  });

  test(
    'dashboard sends release their connections before a long answer, including follow-ups',
    { timeout: 10000 },
    async () => {
      asked = [];
      answerNext = [];
      const { id } = await createChat({});
      const post = (body: object | FormData) =>
        chatRoute.POST({
          params: { id },
          request: new Request('http://localhost/api/chats/' + id, {
            method: 'POST',
            headers: { Prefer: 'respond-async' },
            body: body instanceof FormData ? body : JSON.stringify(body)
          })
        } as Parameters<typeof chatRoute.POST>[0]);
      await assert.rejects(post({ text: '  ' }), { status: 400 });
      const form = new FormData();
      form.set('text', 'Read [#File 1]');
      form.set('[#File 1]', new File(['Garden notes'], 'item.txt'));
      const saved = [];
      for (const body of [form, { text: 'Check dates' }, { text: 'Include times', now: true }]) {
        const response = await post(body);
        assert.equal(response.status, 202);
        saved.push((await response.json()).accepted);
        await until(() => asked.length >= (saved.length === 3 ? 2 : 1));
      }
      assert.match(asked.at(-1)!, /Garden notes/);
      const opened = await chatRoute.GET({ params: { id } } as Parameters<typeof chatRoute.GET>[0]);
      const history = await opened.json();
      assert.deepEqual(
        history.messages.map((m: { id: string }) => m.id),
        saved
      );
      assert.equal(history.thinking, true);
      assert.deepEqual(history.queued, []);
      assert.equal(stopAnswer(id, saved[2]), true);
      await until(() => !waiting(id).thinking);
      assert.equal((await transcript(id)).length, 4);
    }
  );

  test('Undo removes only the selected queued message from history and future turns', async () => {
    asked = [];
    answerNext = [];
    const { id } = await createChat({});
    const first = say(id, 'Plan my Saturday');
    await until(() => asked.length === 1);
    const removed = say(id, 'Visit the aquarium');
    const kept = say(id, 'Keep the morning free');
    await until(() => waiting(id).queued.length === 2);
    const [line, other] = waiting(id).queued;
    const undo = async (undoQueued: string) =>
      (
        await chatRoute.POST({
          params: { id },
          request: new Request(`http://127.0.0.1/api/chats/${id}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ undoQueued })
          })
        } as Parameters<typeof chatRoute.POST>[0])
      ).json();
    assert.deepEqual(await undo(line), { ok: true });
    assert.equal(await removed, null);
    assert.deepEqual(await undo(line), { ok: false });
    assert.deepEqual(waiting(id).queued, [other]);
    await answer(1);
    await until(() => asked.length === 2);
    assert.deepEqual(await undo(other), { ok: false });
    await answer(2);
    await Promise.all([first, kept]);
    assert.match(asked[1], /Keep the morning free/);
    assert.doesNotMatch(asked[1], /aquarium/);
    assert.doesNotMatch((await transcript(id)).join(' '), /aquarium/);
  });

  test('the chat route passes Send now on, so the line joins the answer being written', async () => {
    asked = [];
    answerNext = [];
    const { id } = await createChat({});
    const post = (body: object) =>
      chatRoute.POST({
        params: { id },
        request: new Request(`http://127.0.0.1/api/chats/${id}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body)
        })
      } as Parameters<typeof chatRoute.POST>[0]);
    const first = post({ text: 'Plan my Saturday' });
    await until(() => asked.length === 1);
    const more = post({ text: 'Keep the morning free', now: true });
    await answer(2);
    const [a, b] = await Promise.all(
      [first, more].map(async (r) => ((await (await r).json()) as { reply: { id: string } }).reply)
    );
    assert.equal(a.id, b.id, 'one answer for both');
    assert.match(asked[1], /Plan my Saturday\n\nKeep the morning free/);
  });

  test('Escape from the pill stops its own answer and leaves the next line alone', async () => {
    asked = [];
    answerNext = [];
    const { id } = await createChat({});
    const cancel = new AbortController();
    const first = say(id, 'Asked in the pill', { signal: cancel.signal });
    await until(() => asked.length === 1);
    const other = say(id, 'Later in the chat');
    await until(() => waiting(id).queued.length === 1);
    cancel.abort();
    assert.ok((await first)?.reply.trail?.stopped);
    await answer(2);
    assert.equal(asked.length, 2);
    assert.ok(!(await other)?.reply.failed);
    assert.equal(await say(id, 'Already cancelled', { signal: cancel.signal }), null);
    assert.equal(asked.length, 2);
  });

  test('an aborted queued pill ask never starts or stops the turn in front of it', async () => {
    asked = [];
    answerNext = [];
    const { id } = await createChat({});
    const first = say(id, 'Original chat question');
    await until(() => asked.length === 1);
    const cancel = new AbortController();
    const later = say(id, 'Queued from the pill', { signal: cancel.signal });
    await until(() => waiting(id).queued.length === 1);
    cancel.abort();
    await answer(1);
    assert.ok(!(await first)?.reply.failed);
    assert.ok((await later)?.reply.trail?.stopped);
    assert.equal(asked.length, 1);
  });

  for (const how of ['single', 'bulk', 'folder']) {
    test(
      'Deleting a running chat cancels its entire queue and outstanding cards via ' + how,
      async () => {
        const { deleteChat } = await import('../src/lib/server/chats.ts');
        const { createFolder, deleteFolder, deleteChats } =
          await import('../src/lib/server/chat-folders.ts');
        const { askMacCommand } = await import('../src/lib/server/live/mac-command.ts');
        const { permitAsks, answerPermit } = await import('../src/lib/server/ai/permits.ts');
        const { offer, offersOf } = await import('../src/lib/server/live/session.ts');
        asked = [];
        answerNext = [];
        const folder = await createFolder('Workshop');
        assert.ok(folder);
        const { id } = await createChat({ folder: folder.id });
        const other = await createChat({});
        const first = say(id, 'First question');
        await until(() => asked.length === 1);
        const later = say(id, 'Queued question');
        await until(() => waiting(id).queued.length === 1);
        const controller = new AbortController();
        const request = (chat: string) =>
          askMacCommand(
            chat,
            'Claude',
            { command: 'echo test', cwd: root, reason: 'Check', ms: 1000 },
            controller.signal
          );
        const three = [request(id), request(id), request(id)];
        const separate = request(other.id);
        try {
          const cards = permitAsks().filter((p) => p.chat === id);
          assert.equal(cards.length, 3);
          offer(id, root);
          await deleteChat(id, { onlyEmpty: true });
          assert.equal(permitAsks().filter((p) => p.chat === id).length, 3);
          assert.equal(waiting(id).thinking, true);
          if (how === 'folder') await deleteFolder(folder.id, { chats: 'delete' });
          else if (how === 'bulk') await deleteChats([id]);
          else await deleteChat(id);
          assert.equal(permitAsks().filter((p) => p.chat === id).length, 0);
          assert.equal(permitAsks().filter((p) => p.chat === other.id).length, 1);
          for (const card of cards) assert.equal(answerPermit(card.id, card.code, true), false);
          assert.deepEqual(await Promise.all(three), [null, null, null]);
          await until(() => !waiting(id).thinking);
          assert.deepEqual(await Promise.all([first, later]), [null, null]);
          assert.equal(asked.length, 1);
          assert.deepEqual(offersOf(id), []);
          assert.ok(!(await getChat(id)));
        } finally {
          controller.abort();
          await separate;
          answerNext.at(-1)?.();
        }
      }
    );
  }

  test('Restart reviews the exact turn and queue before stopping either', async () => {
    const { restartJobs } = await import('../src/lib/server/restart.ts');
    asked = [];
    answerNext = [];
    const { id } = await createChat({});
    const first = say(id, 'First test question');
    await until(() => asked.length === 1);
    const current = async () => (await restartJobs(() => true)).find((j) => j.chat === id)!;
    const stale = await current();
    const next = say(id, 'Keep this question');
    await until(() => waiting(id).queued.length === 1);
    const reviewed = await current();
    assert.equal(reviewed.queued, 1);
    assert.notEqual(reviewed.key, stale.key);
    assert.equal(stale.stop!(), false);
    assert.equal(reviewed.stop!(), true);
    assert.ok((await first)?.reply.trail?.stopped);
    assert.equal(await next, null);
    await until(() => !waiting(id).thinking);
    assert.equal(asked.length, 1);
    assert.ok((await getChat(id))?.messages.some((m) => m.text === 'Keep this question'));
  });

  test('Stop answering ends only the selected turn, never resubmits it, and preserves the queue', async () => {
    asked = [];
    answerNext = [];
    const { id } = await createChat({});
    const first = say(id, 'My first question');
    await until(() => asked.length === 1);
    const line = (await getChat(id))!.messages[0].id;
    const next = say(id, 'A separate question');
    await until(() => waiting(id).queued.length === 1);
    assert.equal(stopAnswer(id, 'unrelated'), false);
    assert.equal(stopAnswer(id, line), true);
    assert.equal(sendNow(id), false);
    const stopped = await first;
    assert.ok(stopped?.reply.trail?.stopped);
    assert.match(stopped.reply.text, /You stopped/);
    await until(() => asked.length === 2);
    assert.equal(stopAnswer(id, line), false);
    assert.match(asked[1], /Question: A separate question$/);
    await answer(2);
    assert.ok(!(await next)?.reply.failed);
    assert.equal(asked.length, 2);
  });

  test('Stop after a Dev reload ends the running reply without asking again', async () => {
    asked = [];
    answerNext = [];
    const { id } = await createChat({});
    const first = say(id, 'A long question');
    await until(() => asked.length === 1);
    const line = (await getChat(id))!.messages[0].id;
    const reloaded = await import(
      new URL('../src/lib/server/chats.ts?reload', import.meta.url).href
    );
    assert.equal(reloaded.stopAnswer(id, line), true);
    await until(() => !waiting(id).thinking || asked.length > 1);
    if (asked.length > 1) answerNext.at(-1)!();
    const result = await first;
    assert.equal(asked.length, 1);
    assert.ok(result?.reply.trail?.stopped);
  });

  test('Send now on a waiting line joins it to the answer being written', async () => {
    asked = [];
    answerNext = [];
    const { id } = await createChat({});
    const first = say(id, 'What is on today?');
    await until(() => asked.length === 1);
    const waits = say(id, 'And tomorrow?');
    await until(() => waiting(id).queued.length === 1);
    assert.equal(sendNow(id), true);
    await answer(2);
    const [a, b] = await Promise.all([first, waits]);
    assert.equal(a?.reply.id, b?.reply.id);
    assert.match(asked[1], /What is on today\?\n\nAnd tomorrow\?/);
    assert.equal(sendNow(id), false, 'nothing waits now');
  });

  // A Send now that stopped the answer would leave `first` waiting on a question nobody answers, so
  // the time limit turns that into a failure.
  test(
    'Send now while an answer is written and nothing waits leaves the answer alone',
    { timeout: 5_000 },
    async () => {
      asked = [];
      answerNext = [];
      const { id } = await createChat({});
      const first = say(id, 'What is on today?');
      await until(() => asked.length === 1);
      assert.deepEqual(waiting(id), { thinking: true, queued: [] });
      assert.equal(sendNow(id), false, 'nothing waits, so nothing is sent now');
      const next = `Answer ${n + 1}`;
      await answer(1);
      assert.equal((await first)?.reply.text, next, 'the answer being written is the one saved');
      assert.equal(asked.length, 1, 'the answer is not asked again');
    }
  );
});

describe("Uuli's reactions", () => {
  // Uuli's reactions: the fixed rule over the model's scores, the switch, take-back as a lesson,
  // and a chat line getting its reaction. A stand-in model; the real one is checked against 413
  // hand-written messages by `npm run check:reactions -w @uuli/core`.
  before(emptyMemory);

  const CFG: ReactionConfig = {
    version: 1,
    classes: ['none', '🎉', '🔥', '👏', '😮', '😔', '🫶', '💪', '🤞', '🤔', '🎂', '🙏', '👍'],
    safe_on_serious: ['😔', '🫶', '💪', '🤞', 'none'],
    thresholds: { serious: 0.15, sad: 0.2, react: 0.6, strict: 0.03, cheer: 0.03, single: 0.2 },
    max_length: 96
  };
  const s = (scores: Record<string, number>, serious = 0): ReactionScores => ({ scores, serious });

  before(() => R.useReactionConfig(CFG));
  after(() => {
    R.useReactionConfig(undefined);
    useReactor(null);
    useEmbedder(null);
  });

  test('the rule: confident and not serious reacts; unsure stays quiet', () => {
    assert.equal(R.pick(s({ '🎉': 0.9, none: 0.1 }), CFG), '🎉');
    assert.equal(R.pick(s({ '🎉': 0.55, none: 0.45 }), CFG), null, 'under the react bar');
    assert.equal(R.pick(s({ none: 0.9, '🎉': 0.1 }), CFG), null);
  });

  test('serious news never gets a cheerful reaction, however sure the model is', () => {
    // The serious score holds it back.
    assert.equal(R.pick(s({ '🎉': 0.95, '😔': 0.03 }, 0.25), CFG), null);
    // So does the model's own weight on sad reactions, with a low serious score.
    assert.equal(R.pick(s({ '🎉': 0.7, '😔': 0.25 }, 0.01), CFG), null);
    // Hope is not sadness: 🤞 and 💪 do not hold a reaction back.
    assert.equal(R.pick(s({ '👍': 0.7, '🤞': 0.15, '💪': 0.1 }, 0.01), CFG), '👍');
    // A sad reaction it is sure of still goes on.
    assert.equal(R.pick(s({ '😔': 0.9, '🎉': 0.05 }, 0.9), CFG), '😔');
  });

  test('like reactions count together, but only on a clearly light message', () => {
    // Big good news can split its weight between 🎉 and 🔥; together they are sure.
    assert.equal(R.pick(s({ '🎉': 0.39, '🔥': 0.36, none: 0.1 }, 0.01), CFG), '🎉');
    assert.equal(R.pick(s({ '🎉': 0.39, '🔥': 0.36 }, 0.05), CFG), null, 'not clearly light');
    // The strongest must also stand on its own a little: four faint ones do not add up to a reaction.
    assert.equal(R.pick(s({ '🎉': 0.15, '🔥': 0.15, '👏': 0.15, '😮': 0.16 }, 0.01), CFG), null);
    // Unlike reactions never add up.
    assert.equal(R.pick(s({ '🎉': 0.35, '🙏': 0.35 }, 0.01), CFG), null);
  });

  test('🤔 and 🎂 need the message to be clearly not serious', () => {
    assert.equal(R.pick(s({ '🤔': 0.9 }, 0.01), CFG), '🤔');
    assert.equal(R.pick(s({ '🤔': 0.9 }, 0.04), CFG), null, 'a hard question gets no 🤔');
    assert.equal(R.pick(s({ '🎂': 0.9 }, 0.05), CFG), null, 'a last birthday gets no 🎂');
  });

  test('a correction gets no reaction; a request or a question only a caring one', () => {
    // From blind runs: 😂 on a correction, 🎉 on dates for a complaint letter.
    assert.equal(R.allowed('Two things you have wrong. The swim is my own thing.'), 'none');
    assert.equal(R.allowed("That's not right, the standup starts in January."), 'none');
    assert.equal(R.allowed('No, she is my cousin.'), 'none');
    // The moment model reads the corrections the words miss.
    const read = (correction: number, format = 0) => ({
      scores: { correction, format, constraint: 0 },
      kinds: []
    });
    assert.equal(R.allowed('the swim is my own thing, not because Jess asked', read(0.33)), 'none');
    assert.equal(R.allowed('They missed the 3rd and 10th. Write the whole letter out.'), 'care');
    assert.equal(R.allowed('Should I tell her?'), 'care');
    assert.equal(R.allowed('Signed Ray, plain and polite.', read(0.05, 0.9)), 'care');
    assert.equal(R.allowed('We won the cup!', read(0.05)), 'any');
    // The rule: nothing on a correction, only 😔 or 🫶 on a request.
    assert.equal(R.pick(s({ '🎉': 0.9 }, 0.01), CFG, 'none'), null);
    assert.equal(R.pick(s({ '🎉': 0.9 }, 0.01), CFG, 'care'), null);
    assert.equal(R.pick(s({ '🫶': 0.9 }, 0.3), CFG, 'care'), '🫶');
    assert.equal(R.pick(s({ '🎉': 0.9 }, 0.01), CFG, 'any'), '🎉');
  });

  test('a correction said in a chat gets no reaction, whatever the model scores', async () => {
    useReactor(async () => s({ '🎉': 0.9 }));
    assert.equal(await R.reactTo('You have it wrong, the swim is my own thing.'), null);
    assert.equal(await R.reactTo('Write the letter for me, plain and polite.'), null);
  });

  test('exclamation marks never turn bad news into a cheer: the line is read again without them', async () => {
    const seen: string[] = [];
    useReactor(async (text) => {
      seen.push(text);
      // Invented: the loud line reads as a cheer, the same words without the marks as sad news.
      if (text.startsWith('The shop closed'))
        return text.includes('!') ? s({ '🎉': 0.9 }) : s({ '😔': 0.9 }, 0.9);
      return s({ '🎉': 0.9 });
    });
    assert.equal(await R.reactTo('The shop closed for good!!!'), '😔');
    assert.deepEqual(seen, ['The shop closed for good!!!', 'The shop closed for good.']);
    // Good news stays good news, and a line without marks is read once.
    seen.length = 0;
    assert.equal(await R.reactTo('We won the cup!!!'), '🎉');
    assert.equal(await R.reactTo('We won the cup'), '🎉');
    assert.equal(seen.length, 3);
  });

  test('off in Settings, no model, or a blank line: no reaction', async () => {
    useReactor(async () => s({ '🎉': 0.9 }));
    assert.equal(await R.reactTo('We closed the deal!'), '🎉');
    await R.setReactions(false);
    assert.equal(await R.reactionsOn(), false);
    assert.equal(await R.reactTo('We closed the deal!'), null);
    await R.setReactions(true);
    assert.equal(await R.reactTo('   '), null);
    R.useReactionConfig(null);
    assert.equal(await R.reactTo('We closed the deal!'), null, 'no model on this computer');
    R.useReactionConfig(CFG);
  });

  test('a chat line is read with the two lines before it, oldest first', async () => {
    const { say } = await import('../src/lib/server/chats.ts');
    const { useCliRunner } = await import('../src/lib/server/ai/run.ts');
    const { toolThrough } = await import('./tool-notes.ts');
    useCliRunner(null);
    // Reactions finish independently. Check the ordered context of each message.
    const seen = new Map<string, string[]>();
    useReactor(async (text, context) => {
      seen.set(text, context);
      return s({ none: 0.9 });
    });
    const { id } = await createChat({});
    for (const t of ['one', 'two', 'three', 'four']) await say(id, t);
    for (let i = 0; i < 100 && seen.size < 4; i++) await new Promise((r) => setTimeout(r, 5));
    assert.deepEqual(Object.fromEntries(seen), {
      one: [],
      two: ['one'],
      three: ['one', 'two'],
      four: ['two', 'three']
    });
  });

  test('a chat line gets its reaction; taking it back teaches Uuli, and Undo puts it back', async () => {
    const { say } = await import('../src/lib/server/chats.ts');
    const { useCliRunner } = await import('../src/lib/server/ai/run.ts');
    const { toolThrough } = await import('./tool-notes.ts');
    // No AI is chosen, so the answer is Uuli's plain one; only the reaction matters here.
    useCliRunner(null);
    useReactor(async (text) => (/deal/.test(text) ? s({ '🎉': 0.9 }) : s({ none: 0.9 })));
    // Every text points the same way, so any message is "like" one taken back.
    useEmbedder(async (texts) => texts.map(() => [1, 0]));
    const { id } = await createChat({});
    await say(id, 'We closed the deal!');
    const until = async () => {
      for (let i = 0; i < 100; i++) {
        const line = (await getChat(id))!.messages.find((m) => m.role === 'you');
        if (line?.reaction) return line;
        await new Promise((r) => setTimeout(r, 5));
      }
      assert.fail('no reaction was kept');
    };
    const line = await until();
    assert.equal(line.reaction, '🎉');

    const back = await takeBackReaction(id, line.id);
    assert.equal(back.ok, true);
    assert.match(back.learned!.text, /No reaction on messages like "We closed the deal!"/);
    assert.equal((await getChat(id))!.messages.find((m) => m.id === line.id)!.reaction, null);
    // A message like it gets none now.
    assert.equal(await R.reactTo('We closed another deal!'), null);
    assert.deepEqual(
      await takeBackReaction(id, line.id),
      { ok: false },
      'nothing left to take back'
    );

    assert.equal(await restoreReaction(id, line.id, '🎉'), true);
    assert.equal(await restoreReaction(id, line.id, 'not an emoji'), false);
    assert.equal((await getChat(id))!.messages.find((m) => m.id === line.id)!.reaction, '🎉');
    await (await memory()).db.query(`delete from lessons`);
  });
});
