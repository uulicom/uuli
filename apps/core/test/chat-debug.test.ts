// The chat debug view's server side: the switch, one trace per answer, the routes and Clear.
// One throwaway memory and a stand-in AI. Every item here is made up.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs';
import { join } from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';
import type { AccessChoice } from '@uuli/contract';
import { useEmbedder, useReactor } from '@uuli/models';
import type { TurnTrace } from '../src/lib/chats/turn-trace.ts';
import { answerCall } from '../src/lib/chats/turn-trace-view.ts';
import { claudeStream, codexStream, fakeCli, sealedAsk, type FakeAnswer } from './fake-cli.ts';
import { useThrowawayHome } from './home.ts';
import { axis } from './fake-embed.ts';

const root = useThrowawayHome('chat-debug', { closeMemory: true });

const SAME = axis(0);
before(() => useEmbedder(async (texts: string[]) => texts.map(() => SAME)));
after(() => useEmbedder(null));

const { memory } = await import('@uuli/memory');
const { useCliRunner } = await import('../src/lib/server/ai/run.ts');
type CliRun = import('../src/lib/server/ai/run.ts').CliRun;
const { createChat, deleteChat, say } = await import('../src/lib/server/chats.ts');
const { createFolder, deleteChats, deleteFolder, moveChats } =
  await import('../src/lib/server/chat-folders.ts');
const { answerQuestion } = await import('../src/lib/server/ask.ts');
const { forget } = await import('../src/lib/server/forget.ts');
const { resetForTrial } = await import('../src/lib/server/purge.ts');
const { setChatDebug, tracesDir } = await import('../src/lib/server/chat/debug.ts');
const { TOLD_BUDGET } = await import('../src/lib/server/recall/budget.ts');
const { keepTold } = await import('../src/lib/server/you-told.ts');
const { LEARN_SETTING, removeTold } = await import('../src/lib/server/learned.ts');
const { MAP_HEADING } = await import('../src/lib/server/live/map.ts');
const { handleLocalMcp } = await import('../src/lib/server/live/server.ts');
const { forgetNamed } = await import('../src/lib/server/chat/forget.ts');
const { callAi } = await import('../src/lib/server/ai/call.ts');
const { CallLog, callLog, outsideCallLog, withCallLog } =
  await import('../src/lib/server/ai/call-log.ts');
const { apply } = await import('../src/lib/server/truth/apply.ts');
const switchRoute = await import('../src/routes/api/chat-debug/+server.ts');
const traceRoute = await import('../src/routes/api/chats/[id]/debug/[message]/+server.ts');

const mem = await memory();
const db = mem.db;

/** Every question the chat asked its AI, in order. */
let asked: CliRun[] = [];
/** The answer names line 1 as its source, as the answer's declared shape does. */
const CITES_ONE = (): FakeAnswer => ({ text: 'You have a lot on your list.', sources: [1] });
/** How the stand-in AI answers; a test may change it, and each test starts from `CITES_ONE`. */
let reply: (run: CliRun) => FakeAnswer | Promise<FakeAnswer> = CITES_ONE;
const fake = fakeCli((run) => {
  // Only a run that carries a prompt is a question: Claude's with -p, Codex's `exec`.
  if (!run.driver && !run.args.includes(run.cli === 'codex' ? 'exec' : '-p')) return { stdout: '' };
  asked.push(run);
  return reply(run);
});
/** The system text a run was given. */
const systemOf = (run: CliRun) =>
  run.chatInput?.system ?? run.args[run.args.indexOf('--system-prompt') + 1];

/**
 * Calls one of the turn's own tools from inside the stand-in AI's run, as the AI app does: on a
 * request of its own, outside the turn's call log.
 */
async function callTool(run: CliRun, name: string, args: Record<string, unknown>): Promise<string> {
  const at = run.args.indexOf('--mcp-config');
  assert.ok(run.chatInput?.config || at >= 0, 'the turn offered its tools');
  const config = JSON.parse(readFileSync(run.chatInput?.config ?? run.args[at + 1], 'utf8')) as {
    mcpServers: Record<string, { headers: { Authorization: string } }>;
  };
  const token = config.mcpServers['uuli-local'].headers.Authorization.slice('Bearer '.length);
  const r = await outsideCallLog(() =>
    handleLocalMcp(
      new Request('http://127.0.0.1/mcp/local', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          authorization: `Bearer ${token}`,
          'mcp-protocol-version': '2025-06-18'
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name, arguments: args }
        })
      })
    )
  );
  const body = (await r.json()) as { result?: { content: { text: string }[]; isError?: boolean } };
  assert.ok(body.result && !body.result.isError, `${name}: ${JSON.stringify(body)}`);
  return body.result.content.map((c) => c.text).join('\n');
}

/** GET one answer's trace through its route, as the page asks for it. */
const getTrace = (chat: string, message: string) =>
  traceRoute.GET({ params: { id: chat, message } } as Parameters<typeof traceRoute.GET>[0]);

const status = (e: unknown) => (e as { status?: number }).status;

/** The list's lines: long enough that its budget cannot hold every one a chat carries. */
const ITEMS = 120;
const titleOf = (i: number) =>
  `Return the borrowed folding ladder to the neighbour at number ${String(i).padStart(3, '0')} on Elm Row, with the spare hinge, the paint tray, the two dust sheets and a note saying thank you for the loan over the long weekend`;

/** What they told Uuli: more lines than its budget holds, each told by its own number. */
const TOLD = 60;
const toldLine = (i: number) =>
  `The seed tray at number ${String(i).padStart(3, '0')} on the allotment bench holds the late leeks, the purple sprouting and the spare labels`;
const toldHandles: string[] = [];
const toldOf = (text: string) => /at number \d{3} on the allotment bench/.exec(text)?.[0];

describe('the chat debug trace', () => {
  before(async () => {
    useCliRunner(fake.runner);
    useReactor(async () => null);
    const agent = { cli: 'claude' as const, profileDir: join(root, 'profile') };
    mkdirSync(agent.profileDir, { recursive: true });
    await mem.setSetting('access', {
      aiReadsText: true,
      sources: {},
      folders: [],
      agent
    } satisfies AccessChoice);
    for (let i = 0; i < ITEMS; i++)
      await db.query(
        `insert into keepers (id, kind, title, title_by) values ($1, 'promise', $2, 'you')`,
        [`k:ladder-${i}`, titleOf(i)]
      );
    for (let i = 0; i < TOLD; i++) {
      const told = await keepTold(toldLine(i), 'told');
      if ('handle' in told) toldHandles.push(told.handle);
    }
  });
  after(async () => {
    useCliRunner(null);
    // Gone again, so the next tests' searches find their own lines.
    assert.equal(await removeTold(toldHandles), 'removed');
  });

  beforeEach(async () => {
    for (const t of ['chat_messages', 'chats']) await db.query(`delete from ${t}`);
    await switchRoute.DELETE();
    asked = [];
    reply = CITES_ONE;
  });

  test('with the switch off a turn writes no trace and the route answers 404', async () => {
    await setChatDebug(false);
    const { id } = await createChat({});

    const said = await say(id, 'What is on my list?');

    assert.ok(said, 'the turn was answered');
    assert.equal(asked.length, 1);
    assert.equal(existsSync(tracesDir()), false, 'no trace folder');
    await assert.rejects(getTrace(id, said.reply.id), (e) => status(e) === 404);
    // Turned on later, that answer still has none.
    await setChatDebug(true);
    await assert.rejects(getTrace(id, said.reply.id), (e) => status(e) === 404);
  });

  test("with the switch on a turn's trace holds the sections, budgets and cut lines recall packed", async () => {
    const res = await switchRoute.POST({
      request: new Request('http://127.0.0.1/api/chat-debug', {
        method: 'POST',
        body: JSON.stringify({ on: true })
      })
    } as Parameters<typeof switchRoute.POST>[0]);
    assert.deepEqual(await res.json(), { on: true });
    assert.deepEqual(await (await switchRoute.GET()).json(), { on: true, available: true });
    const { id } = await createChat({});

    const said = await say(id, 'What is on my list?');

    assert.ok(said);
    const file = join(tracesDir(), id, `${said.reply.id}.json`);
    assert.equal(statSync(file).mode & 0o777, 0o600, 'readable by this user alone');
    const trace = (await (await getTrace(id, said.reply.id)).json()) as TurnTrace;
    assert.equal(trace.chat, id);
    assert.equal(trace.message, said.reply.id);
    assert.equal(trace.question, 'What is on my list?');
    // The request behind the answer shown is exactly what the AI was sent.
    assert.equal(asked.length, 1);
    const answer = answerCall(trace);
    assert.equal(answer?.prompt, asked[0].input);
    assert.ok(answer.system && answer.system === systemOf(asked[0]));

    // A chat's turn is lean: what they told Uuli is the section with a budget of its own.
    const told = trace.sections.find((s) => s.pool === 'told');
    assert.ok(told, `a told section in ${trace.sections.map((s) => s.section).join(', ')}`);
    assert.equal(told.budget, TOLD_BUDGET.chat);
    assert.ok(told.sent > 0 && told.sent < TOLD, `${told.sent} of ${TOLD} sent`);
    assert.ok(told.chars <= told.budget);
    const sent = told.lines.map((l) => toldOf(l.text)).filter((t) => t !== undefined);
    assert.ok(sent.length > 0, 'told lines were sent');
    for (const line of sent) assert.ok(asked[0].input.includes(line), `sent: ${line}`);
    // The answer cited line 1.
    assert.deepEqual(trace.used, [1]);
    assert.equal(trace.sections.flatMap((s) => s.lines).find((l) => l.n === 1)?.used, true);

    const cut = trace.cut.filter((c) => c.section === told.section);
    assert.equal(told.found, told.sent + cut.length);
    assert.ok(cut.length > 0, 'some of what they told Uuli was cut');
    for (const c of cut) {
      assert.ok(['budget', 'section-closed', 'cap'].includes(c.why), c.why);
      const line = toldOf(c.text);
      assert.ok(line && !asked[0].input.includes(line), `not sent: ${c.text}`);
    }
    assert.equal(trace.pools.find((p) => p.pool === 'told')?.budget, TOLD_BUDGET.chat);
  });

  test('Clear removes every trace', async () => {
    await setChatDebug(true);
    const { id } = await createChat({});
    const said = await say(id, 'What is on my list?');
    assert.ok(said);
    assert.ok(existsSync(join(tracesDir(), id, `${said.reply.id}.json`)));

    await switchRoute.DELETE();

    assert.equal(existsSync(tracesDir()), false);
    await assert.rejects(getTrace(id, said.reply.id), (e) => status(e) === 404);
  });

  test("an id that is not one of Uuli's names no file", async () => {
    await setChatDebug(true);
    // A file beside the traces that a path out of their folder would name.
    mkdirSync(tracesDir(), { recursive: true });
    const planted = join(tracesDir(), '..', 'planted.json');
    writeFileSync(planted, '{}');
    try {
      await assert.rejects(getTrace('..', 'planted'), (e) => status(e) === 404);
      await assert.rejects(getTrace('..', '..%2Fsettings'), (e) => status(e) === 404);
    } finally {
      rmSync(planted);
    }
  });

  test('the switch changes nothing that is sent or kept: a turn with it on and off asks and keeps the same', async () => {
    /** Clock times and per-call tokens (fences, stand-ins) differ between any two turns. */
    const same = (v: unknown) =>
      JSON.parse(
        JSON.stringify(v)
          .replace(/\b\d{1,2}:\d{2}(:\d{2})?\b/g, 'HH:MM')
          .replace(/their_words_[0-9a-f]{24}/g, 'their_words_X')
          .replace(/\[private (\w+) [^\],]+/g, '[private $1 T')
      ) as unknown;
    const turn = async (on: boolean) => {
      await setChatDebug(on);
      const { id } = await createChat({});
      asked = [];
      const said = await say(id, 'What is on my list?');
      assert.ok(said);
      const row = await db.query(
        `select text, sources, cites, refs, held, failed from chat_messages where id = $1`,
        [said.reply.id]
      );
      // The flags too: hearing the stream for the trace asks the app for nothing more.
      const runs = asked.map((r) => ({
        prompt: r.input,
        system: systemOf(r),
        args: r.args.map((a) => a.replace(/uuli-ai-\w+/g, 'uuli-ai-X'))
      }));
      // Gone before the next turn, so it is not one of that turn's other chats.
      await deleteChat(id);
      return same({ runs, row: row.rows });
    };

    const on = await turn(true);
    const off = await turn(false);

    assert.equal((on as { runs: unknown[] }).runs.length, 1);
    assert.deepEqual(off, on);
  });

  test('a kept trace is not shown while the switch is off', async () => {
    await setChatDebug(true);
    const { id } = await createChat({});
    const said = await say(id, 'What is on my list?');
    assert.ok(said);

    await setChatDebug(false);

    await assert.rejects(getTrace(id, said.reply.id), (e) => status(e) === 404);
    assert.ok(existsSync(join(tracesDir(), id, `${said.reply.id}.json`)), 'kept, only not shown');
  });

  test("deleting a chat, by any way there is, removes its traces and no other chat's", async () => {
    await setChatDebug(true);
    const ids: string[] = [];
    for (let i = 0; i < 4; i++) {
      const { id } = await createChat({});
      plantTrace(id);
      ids.push(id);
    }
    const [one, two, three, four] = ids;

    await deleteChat(one);
    await deleteChats([two]);
    const folder = await createFolder('Allotment');
    assert.ok(folder);
    assert.equal(await moveChats([three], folder.id), 1);
    await deleteFolder(folder.id, { chats: 'delete' });

    assert.deepEqual(readdirSync(tracesDir()), [four]);
  });

  test('Forget on a source removes every trace', async () => {
    plantTrace(randomUUID());

    await forget('calendar');

    assert.equal(existsSync(tracesDir()), false);
  });

  test('a lean turn (Let Uuli open files on) is traced, its map counted with the background it was sent in', async () => {
    await setChatDebug(true);
    const access = await mem.getSetting<AccessChoice>('access');
    await mem.setSetting('access', { ...access!, liveReads: true } satisfies AccessChoice);
    try {
      const { id } = await createChat({});

      const said = await say(id, 'What is on my list?');

      assert.ok(said);
      const trace = (await (await getTrace(id, said.reply.id)).json()) as TurnTrace;
      const prompt = answerCall(trace)?.prompt;
      assert.equal(prompt, asked[0].input);
      const map = prompt.split('\n\n').find((b) => b.startsWith(MAP_HEADING));
      assert.ok(map, 'the lean turn sent the map');
      // Counted before sealing: the heading and lines without the colon and line breaks between.
      const mapChars = map.replaceAll('\n', '').length - 1;
      assert.ok(trace.parts.background >= mapChars, `${trace.parts.background} of ${mapChars}`);
    } finally {
      await mem.setSetting('access', access);
    }
  });

  test('a long first turn fits whole and the trace records no artificial cut', async () => {
    await setChatDebug(true);
    const { id } = await createChat({});
    const long = Array.from(
      { length: 40 },
      (_, i) => `Note ${i + 1}: bed ${i + 1} of the allotment needs mulch before the frost.`
    ).join(' ');
    assert.ok(long.length > 1_500, `${long.length} characters`);
    assert.ok(await say(id, long));
    asked = [];

    const said = await say(id, 'Which bed first?');

    assert.ok(said);
    const trace = (await (await getTrace(id, said.reply.id)).json()) as TurnTrace;
    const cut = trace.cut.filter((c) => c.why === 'history');
    assert.deepEqual(cut, []);
    assert.ok(asked[0].input.includes(long), 'the final note was sent too');
  });

  test('compaction follows optional priorities, keeps the transcript and carries a summary into the next compaction', async () => {
    const { compactContext, getChat } = await import('../src/lib/server/chats.ts');
    const { id } = await createChat({});
    await say(id, 'The sunroom marker is violet.');
    await say(id, 'The guest room marker is green.');
    const instructions = systemOf(asked.at(-1)!);
    assert.match(instructions, /You are Uuli/);
    const before = (await getChat(id))!.messages;
    const last = before.at(-1)!.id;
    asked = [];
    assert.equal(await compactContext(id, before[1].id, ''), false);
    assert.equal(asked.length, 0);
    reply = () => ({ value: { summary: 'Guest room uses green.' } });
    assert.equal(await compactContext(id, last, 'Keep only the guest room.'), true);
    assert.match(asked[0].input, /Keep only the guest room/);
    assert.match(asked[0].input, /sunroom marker/);
    assert.equal(await compactContext(id, last, ''), false);
    const read = (await getChat(id))!.messages;
    assert.deepEqual(
      read.map((m) => m.text),
      before.map((m) => m.text)
    );
    assert.ok(!JSON.stringify(read).includes('Guest room uses green.'));
    asked = [];
    reply = CITES_ONE;
    const next = await say(id, 'Which rooms are mentioned?');
    assert.ok(next);
    assert.match(asked[0].input, /Guest room uses green/);
    assert.equal(systemOf(asked[0]), instructions);
    assert.doesNotMatch(systemOf(asked[0]), /Guest room uses green|Keep only the guest room/);
    assert.doesNotMatch(asked[0].input, /sunroom marker|Keep only the guest room/);
    reply = () => ({ value: { summary: 'There is a green guest room.' } });
    assert.equal(await compactContext(id, next.reply.id, ''), true);
    assert.match(asked[1].input, /Guest room uses green/);
    assert.match(asked[1].input, /Which rooms are mentioned/);
    assert.doesNotMatch(asked[1].input, /What to keep|sunroom marker/);
  });

  test('Dev rebuilds its short instructions and live help after compaction', async () => {
    const { compactContext } = await import('../src/lib/server/chats.ts');
    const dev = process.env.VITE_UULI_DESKTOP_DEV;
    const access = await mem.getSetting<AccessChoice>('access');
    try {
      process.env.VITE_UULI_DESKTOP_DEV = 'daily';
      await mem.setSetting('access', { ...access!, liveReads: true });
      const { id } = await createChat({});
      const first = await say(id, 'The fictional light is cyan.');
      assert.ok(first);
      const system = systemOf(asked[0]);
      assert.match(system, /uuli_help/);
      assert.doesNotMatch(system, /Uuli's pages:/);
      assert.ok(system.length < 9000, String(system.length));
      reply = () => ({ value: { summary: 'The light is cyan.' } });
      assert.ok(await compactContext(id, first.reply.id, 'Keep the color.'));
      assert.doesNotMatch(systemOf(asked[1]), /uuli_help/);
      let help = '';
      reply = async (run) => {
        help = await callTool(run, 'uuli_help', { topic: 'settings' });
        return CITES_ONE();
      };
      assert.ok(await say(id, 'Where are settings?'));
      assert.equal(systemOf(asked[2]), system);
      assert.match(asked[2].input, /The light is cyan/);
      assert.match(help, /Sources & folders/);
      assert.doesNotMatch(help, /cyan|Keep the color/);
    } finally {
      if (dev === undefined) delete process.env.VITE_UULI_DESKTOP_DEV;
      else process.env.VITE_UULI_DESKTOP_DEV = dev;
      await mem.setSetting('access', access);
    }
  });

  test('long compaction considers the middle and repeats the priority on each pass', async () => {
    const { summarize } = await import('../src/lib/server/compact.ts');
    const { chatTarget } = await import('../src/lib/server/chat-models.ts');
    const { historyBudget } = await import('../src/lib/server/chat-window.ts');
    const { id } = await createChat({});
    const target = (await chatTarget(id))!;
    const size = Math.floor(historyBudget(target.agent, {}) * 0.37);
    const history = ['Start', 'Middle', 'End'].map((label) => ({
      role: 'you' as const,
      text: label + ' of the orchard. ' + 'apple tree. '.repeat(Math.ceil(size / 12))
    }));
    reply = () => ({
      value: { summary: asked.length === 1 ? 'Middle rows are planted.' : 'All rows planted.' }
    });
    const summary = await summarize(target, history, 'Preserve planting details.');
    assert.equal(summary, 'All rows planted.');
    assert.equal(asked.length, 2);
    assert.match(asked[0].input, /Middle of the orchard/);
    assert.match(asked[1].input, /Middle rows are planted/);
    assert.match(asked[1].input, /End of the orchard/);
    for (const run of asked) assert.match(run.input, /Preserve planting details/);
  });

  test('cancelled compaction cannot replace context or save the instruction', async () => {
    const { compactContext, getChat } = await import('../src/lib/server/chats.ts');
    const { id } = await createChat({});
    const first = await say(id, 'The studio marker is pink.');
    const controller = new AbortController();
    reply = () => {
      controller.abort();
      return { value: { summary: 'An abandoned summary.' } };
    };
    await compactContext(id, first!.reply.id, 'Keep studio details', controller.signal).then(
      (ok) => assert.equal(ok, false),
      () => assert.ok(controller.signal.aborted)
    );
    const read = await getChat(id);
    assert.equal(read!.messages.at(-1)?.trail?.carry, undefined);
    assert.doesNotMatch(JSON.stringify(read), /Keep studio details|abandoned summary/);
    reply = () => ({ value: { summary: 'Pink studio.' } });
    assert.ok(await compactContext(id, first!.reply.id, ''));
  });

  test('unsuccessful compaction leaves prior context available', async () => {
    const { compactContext, getChat } = await import('../src/lib/server/chats.ts');
    const { id } = await createChat({});
    const first = await say(id, 'The orchard marker is red.');
    reply = () => ({ value: { summary: '  ' } });
    await assert.rejects(compactContext(id, first!.reply.id, ''));
    assert.equal((await getChat(id))!.messages.at(-1)?.trail?.carry, undefined);
    reply = CITES_ONE;
    asked = [];
    await say(id, 'Which marker?');
    assert.match(asked[0].input, /orchard marker/);
  });

  test("a turn's trace holds its AI call with each model request and tool call inside it, in order, with what went and came back", async () => {
    await setChatDebug(true);
    const { id } = await createChat({});
    const tools = [
      {
        name: 'mcp__uuli-local__search_memory',
        input: { query: 'ladder' },
        result: '[201] The folding ladder goes back to Elm Row.'
      },
      {
        name: 'mcp__uuli-local__list_items',
        input: { status: 'open' },
        result: 'Nothing else is open.',
        error: true
      }
    ];
    const text = 'Take the ladder back to Elm Row.';
    reply = () => ({ text, sources: [1], stream: claudeStream({ tools, text, sources: [1] }) });

    const said = await say(id, 'What is on my list?');

    assert.ok(said);
    const trace = (await (await getTrace(id, said.reply.id)).json()) as TurnTrace;
    assert.deepEqual(
      trace.calls.map((c) => [c.kind, c.part]),
      [
        ['local', 'before'],
        ['ai', 'answer']
      ]
    );
    assert.equal(trace.calls[0].purpose, 'recall');
    assert.match(trace.calls[0].label, /^Recall on this Mac/);
    const answer = trace.calls[1];
    assert.equal(answer.prompt, asked[0].input);
    assert.equal(answer.ok, true);
    assert.equal(JSON.parse(answer.response ?? '').answer, text);
    const steps = answer.steps ?? [];
    assert.deepEqual(
      steps.map((s) => [s.kind, s.label]),
      [
        ['model', 'Model request 1'],
        ['tool', tools[0].name],
        ['tool', tools[1].name],
        ['model', 'Model request 2'],
        ['tool', 'StructuredOutput']
      ]
    );
    const [first, search, list, second] = steps;
    assert.match(first.response ?? '', /Calls mcp__uuli-local__search_memory \{"query":"ladder"\}/);
    assert.deepEqual(JSON.parse(search.prompt ?? ''), tools[0].input);
    assert.equal(search.response, tools[0].result);
    assert.equal(search.ok, true);
    assert.deepEqual(JSON.parse(list.prompt ?? ''), tools[1].input);
    assert.equal(list.response, tools[1].result);
    assert.equal(list.ok, false, 'a tool that failed is marked failed');
    // The second request was given back what both tools answered, and wrote the answer.
    assert.ok(second.prompt?.includes(tools[0].result) && second.prompt.includes(tools[1].result));
    assert.match(second.response ?? '', /StructuredOutput/);
    for (const s of steps) assert.ok(s.at >= answer.at, `${s.label} starts inside its call`);
  });

  test('every AI call made under one log is heard, in order, with its words, and a failed one as failed', async () => {
    const log = new CallLog();
    reply = (run) =>
      run.input === 'Second.'
        ? { code: 1 }
        : { text: 'First answer.', usage: { output_tokens: 7 } };
    const agent = { cli: 'claude' as const, profileDir: join(root, 'profile') };

    await withCallLog(log, async () => {
      await callAi({ ...(await sealedAsk('dev-judge', 'Judge it.', 'First.')), agent, ms: 5_000 });
      log.part = 'after';
      await callAi({ ...(await sealedAsk('dev-judge', 'Judge it.', 'Second.')), agent, ms: 5_000 });
    });

    assert.equal(callLog(), undefined, 'no log is heard outside the turn that opened it');
    assert.deepEqual(
      log.calls.map((c) => [c.kind, c.part, c.prompt, c.response, c.ok, c.why, c.tokens]),
      [
        ['ai', 'before', 'First.', 'First answer.', true, undefined, 7],
        ['ai', 'after', 'Second.', undefined, false, 'failed', null]
      ]
    );
    assert.ok(log.calls.every((c) => c.system?.startsWith('Judge it.')));
    assert.ok(log.calls[1].at >= log.calls[0].at + log.calls[0].ms - 1);
  });

  test("a Codex call's model requests and tool calls are traced in order, with what went and came back", async () => {
    const log = new CallLog();
    const tools = [
      { name: 'mcp__uuli-local__search_memory', input: { query: 'ladder' }, result: 'R1' },
      { name: 'mcp__uuli-local__list_items', input: { status: 'open' }, result: '', error: true }
    ];
    const text = 'Take the ladder back.';
    reply = () => ({ text, stream: codexStream({ tools, text }) });
    const agent = { cli: 'codex' as const, profileDir: join(root, 'profile') };

    await withCallLog(log, async () => {
      await callAi({ ...(await sealedAsk('dev-judge', 'Judge it.', 'First.')), agent, ms: 5_000 });
    });

    const steps = log.calls[0]?.steps ?? [];
    assert.deepEqual(
      steps.map((s) => [s.kind, s.label, s.ok]),
      [
        ['model', 'Model request 1', true],
        ['tool', 'uuli-local.search_memory', true],
        ['tool', 'uuli-local.list_items', false],
        ['model', 'Model request 2', true]
      ]
    );
    const [first, search, , second] = steps;
    assert.match(first.response ?? '', /^Thinking: Working it out\./);
    assert.deepEqual(JSON.parse(search.prompt ?? ''), tools[0].input);
    assert.equal(search.response, 'R1');
    assert.ok(second.prompt?.includes('R1'), 'the second request was given what the tool answered');
    assert.equal(second.response, text);
  });

  test('a call heard by a log sends the same flags as the same call unheard', async () => {
    const agent = { cli: 'claude' as const, profileDir: join(root, 'profile') };
    const argsOf = async (heard: boolean) => {
      asked = [];
      const call = async () =>
        callAi({ ...(await sealedAsk('dev-judge', 'Judge it.', 'Same.')), agent, ms: 5_000 });
      await (heard ? withCallLog(new CallLog(), call) : call());
      return asked[0].args.map((a) => a.replace(/uuli-ai-\w+/g, 'uuli-ai-X'));
    };

    assert.deepEqual(await argsOf(true), await argsOf(false));
  });

  test('logs open at once each hear only their own calls, and a call outside both is heard by neither', async () => {
    reply = (run) => ({ text: `Said ${run.input}`, stream: claudeStream({ text: 'x' }), pace: 3 });
    const agent = { cli: 'claude' as const, profileDir: join(root, 'profile') };
    const ask = async (p: string) =>
      callAi({
        ...(await sealedAsk('dev-judge', 'Judge it.', p)),
        agent,
        ms: 5_000,
        onLine: () => {}
      });
    const a = new CallLog();
    const b = new CallLog();

    await Promise.all([
      withCallLog(a, async () => {
        await ask('A1');
        await ask('A2');
      }),
      withCallLog(b, () => Promise.all([ask('B1'), ask('B2')])),
      ask('Outside.')
    ]);

    assert.deepEqual(
      a.calls.map((c) => c.prompt),
      ['A1', 'A2']
    );
    assert.deepEqual(new Set(b.calls.map((c) => c.prompt)), new Set(['B1', 'B2']));
  });

  test('calls are listed in the order they started, not the order they finished', async () => {
    reply = (run) => ({ text: 'Done.', pace: run.input === 'Slow.' ? 60 : 0 });
    const agent = { cli: 'claude' as const, profileDir: join(root, 'profile') };
    const ask = async (p: string) =>
      callAi({
        ...(await sealedAsk('dev-judge', 'Judge it.', p)),
        agent,
        ms: 5_000,
        onLine: () => {}
      });
    const log = new CallLog();

    await withCallLog(log, async () => {
      const slow = ask('Slow.');
      await new Promise((r) => setTimeout(r, 10));
      await Promise.all([slow, ask('Quick.')]);
    });

    assert.deepEqual(
      log.calls.map((c) => c.prompt),
      ['Slow.', 'Quick.']
    );
  });

  test('an AI event the trace cannot read fails nothing: the call answers as it would unheard', async () => {
    const agent = { cli: 'claude' as const, profileDir: join(root, 'profile') };
    const odd = [
      { type: 'assistant' },
      { type: 'assistant', message: { content: [{ type: 'text', text: 'Hi.' }] } }
    ];
    reply = () => ({ text: 'Hi.', stream: odd });
    const call = async () =>
      callAi({
        ...(await sealedAsk('dev-judge', 'Judge it.', 'P.')),
        agent,
        ms: 5_000,
        onLine: () => {}
      });

    const unheard = await call();
    const heard = await withCallLog(new CallLog(), call);

    assert.equal(unheard.ok, true);
    assert.deepEqual([heard.ok, heard.ok && heard.value], [true, unheard.ok && unheard.value]);
  });

  test('retrying a failed turn preserves a fresh start through subsequent replies', async () => {
    const { compactContext, tryAgain } = await import('../src/lib/server/chats.ts');
    const { id } = await createChat({});
    await say(id, 'The old paint color is violet.');
    reply = () => ({ code: 1 });
    const failed = await say(id, 'Name a new paint color.');
    assert.ok(failed?.reply.failed);
    reply = () => ({ value: { summary: 'Choosing another color.' } });
    assert.equal(await compactContext(id, failed.reply.id, ''), true);
    asked = [];
    reply = CITES_ONE;
    assert.ok(await tryAgain(id, failed.reply.id));
    await say(id, 'Tell me another.');
    assert.equal(asked.length, 2);
    for (const request of asked) {
      assert.match(request.input, /Choosing another color/);
      assert.ok(!request.input.includes('old paint color'));
      assert.ok(request.input.includes('Name a new paint color.'));
    }
  });

  test('a turn whose AI call failed is traced with that call failed', async () => {
    await setChatDebug(true);
    const { id } = await createChat({});
    reply = () => ({ code: 1 });

    const said = await say(id, 'What is on my list?');

    assert.ok(said);
    const trace = (await (await getTrace(id, said.reply.id)).json()) as TurnTrace;
    const answer = answerCall(trace);
    assert.equal(answer?.ok, false);
    assert.equal(answer.why, 'failed');
    assert.equal(answer.prompt, asked[0].input);
  });
});

/** A trace folder for a chat, as a traced turn leaves one. */
function plantTrace(chat: string): void {
  mkdirSync(join(tracesDir(), chat), { recursive: true });
  writeFileSync(join(tracesDir(), chat, `${randomUUID()}.json`), '{}');
}

/** The day `days` from now, as the list keeps a due day. */
function dayIn(days: number): string {
  const d = new Date(Date.now() + days * 86_400_000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** The line number the prompt gave a line matching `re`. */
function numberOf(input: string, re: RegExp): string {
  const line = input.split('\n').find((l) => /^\[\d+\]/.test(l) && re.test(l));
  assert.ok(line, `no line matching ${re} in:\n${input}`);
  return /^\[(\d+)\]/.exec(line)![1];
}

/** Priya's ask for a lift to the gala, someone else's line on the list. */
async function gala(): Promise<void> {
  await db.query(
    `insert into keepers (id, kind, title, who, status, due_day, evidence, found, title_by)
     values ('k-lift', 'ask', 'Could you take Ola to the swim gala on Thursday?', 'Priya Venn',
             'open', $1, '[]', now(), 'them')`,
    [dayIn(3)]
  );
}

describe('the chat debug switch in the built app', () => {
  test('is not offered, cannot be turned on, and a saved on is read as off', async () => {
    await setChatDebug(true);
    process.env.UULI_APP = '1';
    try {
      assert.deepEqual(await (await switchRoute.GET()).json(), { on: false, available: false });
      await assert.rejects(
        switchRoute.POST({
          request: new Request('http://127.0.0.1/api/chat-debug', {
            method: 'POST',
            body: JSON.stringify({ on: true })
          })
        } as Parameters<typeof switchRoute.POST>[0]),
        (e) => status(e) === 404
      );
    } finally {
      delete process.env.UULI_APP;
      await setChatDebug(false);
    }
  });
});

describe('the chat debug trace, beside what the gate held', () => {
  before(async () => {
    useCliRunner(fake.runner);
    // A short list, so the one item each test adds is always read.
    await db.query(`delete from keepers`);
  });
  after(() => useCliRunner(null));

  beforeEach(async () => {
    for (const t of ['chat_messages', 'chats']) await db.query(`delete from ${t}`);
    await switchRoute.DELETE();
    await setChatDebug(true);
    asked = [];
    reply = CITES_ONE;
  });

  test("a secret the gate holds is traced with its stand-in from the chat's earlier turn, and the list tool leaves it out", async () => {
    await db.query(
      `insert into keepers (id, kind, title, title_by) values ('k-gate', 'promise', $1, 'you')`,
      ['Tell Nell the side gate code is 2580 before Friday afternoon']
    );
    try {
      const { id } = await createChat({});
      assert.ok(await say(id, 'The side gate code is 2580. Is it still the same on Friday?'));
      asked = [];
      // The list is not in a chat's prompt: its AI reads it with `list_items`.
      let listed = '';
      reply = async (run) => {
        listed = await callTool(run, 'list_items', {});
        return CITES_ONE();
      };

      const said = await say(id, 'And what else is on Friday?');

      assert.ok(said);
      const trace = (await (await getTrace(id, said.reply.id)).json()) as TurnTrace;
      const shown = answerCall(trace);
      assert.ok(shown?.prompt);
      // The list tool leaves a held item out whole and says one line was held: no stand-in.
      assert.match(listed, /held back one line/);
      assert.doesNotMatch(listed, /2580/);
      const said1 = trace.held.find((h) => h.section === 'conversation');
      assert.ok(said1, `a held conversation line in ${JSON.stringify(trace.held)}`);
      // Each held line once.
      assert.deepEqual(
        trace.held.map((h) => h.section),
        ['conversation'],
        JSON.stringify(trace.held)
      );
      assert.match(said1.text, /2580/);
      assert.ok(said1.standIn && shown.prompt.includes(said1.standIn), 'its stand-in was sent');
      assert.doesNotMatch(shown.prompt, /2580/);
    } finally {
      await db.query(`delete from keepers where id = 'k-gate'`);
    }
  });

  test('a line held in another chat is left out of the search whole, and nothing of it is traced as sent', async () => {
    const other = await createChat({});
    assert.ok(
      await say(other.id, 'The side gate code is 2580. Is the clinic open in the morning?')
    );
    const { id } = await createChat({});
    asked = [];
    // Earlier chats are not in a chat's prompt: its AI finds them with `search_chats`.
    let found = '';
    reply = async (run) => {
      found = await callTool(run, 'search_chats', { query: 'side gate code clinic' });
      return CITES_ONE();
    };

    const said = await say(id, 'What is the side gate code at the clinic?');

    assert.ok(said);
    const trace = (await (await getTrace(id, said.reply.id)).json()) as TurnTrace;
    // The search leaves a held line out whole and says one line was held: no stand-in to trace.
    assert.match(found, /1 line was left out: .*password or a one-time code/);
    assert.doesNotMatch(found, /2580/);
    assert.deepEqual(trace.held, [], JSON.stringify(trace.held));
    assert.doesNotMatch(answerCall(trace)?.prompt ?? '', /2580/);
  });

  test('a line a memory search holds is traced under the tools with its stand-in, never its words', async () => {
    const told = await apply('test', [
      {
        op: 'add',
        claim: {
          subject: 'self',
          text: 'The side gate code is 4417.',
          source: 'uuli.reveal',
          force: 'settles',
          bound: 'exact'
        }
      }
    ]);
    const { id } = await createChat({});
    // What Uuli worked out is not in a chat's prompt: its AI finds it with `search_memory`.
    let found = '';
    reply = async (run) => {
      found = await callTool(run, 'search_memory', { query: 'side gate code' });
      return CITES_ONE();
    };

    const said = await say(id, 'What is the side gate code?');

    assert.ok(said);
    const trace = (await (await getTrace(id, said.reply.id)).json()) as TurnTrace;
    const held = trace.held.filter((h) => /4417/.test(h.text));
    assert.deepEqual(
      held.map((h) => [h.section, h.went]),
      [['tools', 'stand-in']],
      JSON.stringify(trace.held)
    );
    assert.ok(held[0].standIn, 'the trace names its stand-in');
    assert.doesNotMatch(found, /4417/);
    assert.doesNotMatch(asked[0].input, /4417/);
    await apply('test', [{ op: 'end', target: told.added[0] }]);
  });

  test('a code, number or link masked while sealing is traced in the part it came from', async () => {
    await db.query(
      `insert into keepers (id, kind, title, who, status, evidence, found, title_by) values
       ('k-ring', 'ask', 'Could you ring me on 07700900123 about https://example.com/gala-tickets for the swim gala?', 'Priya Venn', 'open', '[]', now(), 'them')`
    );
    try {
      const { id } = await createChat({});
      reply = () => ({ text: 'The hall is on 07700900456.', sources: [] });
      assert.ok(await say(id, 'What is the hall number for the gala?'));
      asked = [];
      let listed = '';
      reply = async (run) => {
        listed = await callTool(run, 'list_items', {});
        return CITES_ONE();
      };

      const said = await say(id, 'What did Priya ask me about the gala?');

      assert.ok(said);
      const trace = (await (await getTrace(id, said.reply.id)).json()) as TurnTrace;
      const where = (re: RegExp) =>
        trace.held.filter((h) => re.test(h.text)).map((h) => [h.section, h.category]);
      assert.deepEqual(where(/07700900123/), [['tools', 'masked']], JSON.stringify(trace.held));
      assert.deepEqual(where(/gala-tickets/), [['tools', 'masked']]);
      // Uuli's own earlier answer is masked before sealing, and stays the conversation's.
      assert.deepEqual(where(/07700900456/), [['conversation', 'masked']]);
      for (const h of trace.held.filter((x) => x.category === 'masked'))
        assert.ok(h.standIn && (asked[0].input + listed).includes(h.standIn), `sent: ${h.standIn}`);
    } finally {
      await db.query(`delete from keepers where id = 'k-ring'`);
    }
  });

  test('a turn that asked to forget keeps no trace of its own', async () => {
    let forgot = '';
    reply = async (run) => {
      forgot = await callTool(run, 'forget', { lines: [1], because: 'Please forget that' });
      return CITES_ONE();
    };
    const { id } = await createChat({});

    const said = await say(id, 'Please forget that.');

    assert.ok(said);
    assert.match(forgot, /Uuli forgets those lines/);
    assert.equal(existsSync(join(tracesDir(), id, `${said.reply.id}.json`)), false);
  });

  test('what the note tool kept is traced as noted', async () => {
    // Automatic notes are kept only with "Learn from my chats" on.
    await mem.setSetting(LEARN_SETTING, true);
    reply = async (run) => {
      await callTool(run, 'note', {
        text: 'The allotment shed key is with Tomas',
        because: 'the allotment shed key is with Tomas'
      });
      return CITES_ONE();
    };
    const { id } = await createChat({});

    const said = await say(id, 'Note that the allotment shed key is with Tomas.');

    assert.ok(said);
    const trace = (await (await getTrace(id, said.reply.id)).json()) as TurnTrace;
    assert.deepEqual(trace.noted, ['The allotment shed key is with Tomas']);
  });

  test('"forget that" on a line the user told Uuli removes every trace', async () => {
    const told = await apply('test', [
      {
        op: 'add',
        claim: {
          subject: 'self',
          text: 'I keep the shed key under the water butt.',
          source: 'you',
          force: 'settles',
          bound: 'exact'
        }
      }
    ]);
    plantTrace(randomUUID());

    const gone = await forgetNamed([`told:${told.added[0]}`]);

    assert.equal(gone.length, 1, 'the told line was forgotten');
    assert.equal(existsSync(tracesDir()), false);
  });

  test("a rebuild a turn queued runs outside it: the trace keeps only the turn's own calls", async () => {
    const { notRight } = await import('../src/lib/server/truth/bind.ts');
    const { formHeadline } = await import('../src/lib/server/truth/formed.ts');
    const rebuild = await import('../src/lib/server/truth/rebuild.ts');
    rebuild.clearRebuilds();
    const [oars] = (
      await apply('test', [
        {
          op: 'add',
          claim: {
            subject: 'self',
            text: 'You keep the club oars varnished.',
            source: 'uuli.reveal',
            force: 'states',
            bound: 'sure'
          }
        }
      ])
    ).added;
    await formHeadline({ headline: 'You hold the boathouse together.' }, new Date(), [[oars]]);
    await notRight(oars, { words: 'Pippa varnishes them now.' });
    rebuild.clearRebuilds();
    // The rebuild the turn's recall queues runs while the turn still answers: the chat's answer
    // waits for it to be asked, then streams slowly while it finishes.
    rebuild.rebuildHold(1);
    let asked!: () => void;
    const rebuildAsked = new Promise<void>((r) => (asked = r));
    const ran: string[] = [];
    reply = async (run) => {
      const at = run.args.indexOf('--json-schema');
      const chat = (run.chatInput?.schema ?? run.args[at + 1]).includes('"sources"');
      ran.push(chat ? 'chat' : 'rebuild');
      if (!chat) {
        asked();
        return { value: { parts: [] } };
      }
      // A chat's prompt carries no headline: the search its AI runs is what queues the rebuild.
      await callTool(run, 'search_memory', { query: 'boathouse' });
      await Promise.race([rebuildAsked, new Promise((r) => setTimeout(r, 2_000))]);
      return {
        text: 'An answer.',
        sources: [],
        stream: claudeStream({ text: 'An answer.' }),
        pace: 15
      };
    };
    try {
      const { id } = await createChat({});

      const said = await say(id, 'What do I do at the boathouse?');

      assert.ok(said);
      assert.deepEqual(ran.toSorted(), ['chat', 'rebuild'], 'the rebuild ran during the turn');
      const trace = (await (await getTrace(id, said.reply.id)).json()) as TurnTrace;
      assert.deepEqual(
        trace.calls.map((c) => [c.kind, c.purpose]),
        [
          ['local', 'recall'],
          ['ai', 'chat']
        ]
      );
    } finally {
      rebuild.clearRebuilds();
      rebuild.rebuildHold();
    }
  });

  // Last: it empties memory.
  test('the trial reset removes every trace', async () => {
    plantTrace(randomUUID());

    await resetForTrial();

    assert.equal(existsSync(tracesDir()), false);
  });
});
