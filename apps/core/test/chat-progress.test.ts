// A chat shows what Uuli is doing while it answers (2026-12-05): real steps only, from Uuli's own
// work and the AI app's stream, and the answer as it is written with Uuli's control lines (Noted,
// Bucket, Used and cited line numbers) never on screen. A stand-in AI streams as each app does.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import type { AccessChoice } from '@uuli/contract';
import { useEmbedder } from '@uuli/models';
import { claudeStream, codexStream, fakeCli, type FakeAnswer, type FakeTool } from './fake-cli.ts';

const root = mkdtempSync(join(tmpdir(), 'uuli-chat-progress-'));
const keepHome = process.env.HOME;
process.env.HOME = join(root, 'home');
process.env.UULI_HOME = join(root, 'uuli');
process.env.UULI_NO_WATCH = '1';
mkdirSync(process.env.HOME, { recursive: true });
mkdirSync(process.env.UULI_HOME, { recursive: true });
after(() => {
  process.env.HOME = keepHome;
  rmSync(root, { recursive: true, force: true });
});

const SAME = Array.from({ length: 384 }, (_, i) => (i === 0 ? 1 : 0));
before(() => useEmbedder(async (texts) => texts.map(() => SAME)));
after(() => useEmbedder(null));

const { memory } = await import('@uuli/memory');
const { rulesFor } = await import('@uuli/funnel');
const { useCliRunner } = await import('../src/lib/server/ai/run.ts');
const { createChat, getChat, say, watchAnswer } = await import('../src/lib/server/chats.ts');
const { AnswerProgress, countWords, shownDraft, toolWords } =
  await import('../src/lib/server/chat-progress.ts');
const { withoutToolTags } = await import('../src/lib/server/recall/used.ts');

/** What the stand-in AI answers next. */
let next: FakeAnswer = { text: '' };
const fake = fakeCli((run) => (run.driver ? next : { stdout: '' }));

before(async () => {
  useCliRunner(fake.runner);
  (await import('@uuli/models')).useReactor(async () => null);
});
after(() => useCliRunner(null));

async function useAgent(cli: 'claude' | 'codex') {
  const agent = { cli, profileDir: join(root, `login-${cli}`) };
  mkdirSync(agent.profileDir, { recursive: true });
  await (
    await memory()
  ).setSetting('access', {
    aiReadsText: true,
    sources: {},
    folders: [],
    agent
  } satisfies AccessChoice);
}

/** An answer with a read tool's name in it, which never shows. */
const ANSWER = [
  'Saturday is open until **4 pm** [read_calendar], then dinner at Rosa’s.',
  '',
  '- Pack the tent'
].join('\n');

const TOOL_NAME = /\[read_calendar\]/;

const CALENDAR: FakeTool = {
  name: 'mcp__claude_ai_Google_Calendar__list_events',
  input: {
    calendarId: 'primary',
    timeMin: '2026-12-05T00:00:00Z',
    timeMax: '2026-12-08T00:00:00Z'
  },
  result: JSON.stringify({ events: [{ summary: 'Dinner' }, { summary: 'Run' }] })
};

test('the answer shows as written, as it is kept, but a tool name', () => {
  // Once whole, what showed is the answer Uuli keeps (`withoutToolTags`).
  assert.equal(shownDraft(ANSWER), withoutToolTags(ANSWER));
  assert.doesNotMatch(shownDraft(ANSWER), TOOL_NAME);
  // No line of the AI's is read as a control line: every word of it shows.
  assert.equal(shownDraft('Done.\nUsed: 10'), 'Done.\nUsed: 10');
  assert.equal(shownDraft('Use the side gate'), 'Use the side gate');
});

test('connected app tool lookups and calls have distinct progress and completion text', () => {
  const lookup = toolWords('mcp__uuli-local__connection_tools', {}, () => null);
  assert.equal(lookup.text, 'Looking up tools in a connected app');
  assert.equal(lookup.done, 'looked up tools in a connected app');

  for (const tool of ['list_issues', 'create_issue']) {
    const call = toolWords('mcp__uuli-local__connection_call', { tool }, () => null);
    assert.equal(call.text, 'Using a connected app');
    assert.equal(call.done, 'used a connected app');
    assert.equal(call.verb, 'use');
  }
});

test('a tool call is said in plain words: its service, plain dates and only the user’s own words', () => {
  const question = 'Put guest post authoring on my calendar Friday';
  const say = rulesFor('say', []);
  const p = new AnswerProgress(question, say);
  const quote = (t: string) => (p as unknown as { quote: (t: string) => string | null }).quote(t);
  assert.equal(
    toolWords(CALENDAR.name, CALENDAR.input, quote).text,
    'Checking your Google Calendar for Dec 5 to 7'
  );
  const add = 'mcp__claude_ai_Google_Calendar__create_event';
  assert.equal(
    toolWords(
      add,
      { summary: 'Guest post authoring', start: { dateTime: '2026-12-11T10:00:00' } },
      quote
    ).text,
    'Adding “Guest post authoring” to your Google Calendar on Dec 11'
  );
  // A title the user did not write shows as "something".
  assert.equal(
    toolWords(add, { summary: 'Call with Marco about the lease' }, quote).text,
    'Adding something to your Google Calendar'
  );
  // A search the AI wrote itself is named by its service only.
  assert.equal(
    toolWords('mcp__gmail__search_gmail_messages', { query: 'from:marco invoice' }, quote).text,
    'Searching your Gmail'
  );
  // One server with several services: the tool names which.
  assert.equal(toolWords('mcp__gmail__get_events', {}, quote).text, 'Checking your calendar');
  assert.equal(
    toolWords('mcp__uuli-transfer__upload_to_linear', {}, quote).text,
    'Uploading to Linear'
  );
  assert.equal(toolWords('mcp__plaud__transcribe', {}, quote).text, 'Using Plaud: transcribe');
  // The user's own words the secret check holds do not show.
  const held = new AnswerProgress('Put wifi password: orchard42 on my calendar', say);
  const heldQuote = (t: string) =>
    (held as unknown as { quote: (t: string) => string | null }).quote(t);
  assert.equal(
    toolWords(add, { summary: 'wifi password: orchard42' }, heldQuote).text,
    'Adding “wifi password: orchard42” to your Google Calendar'
  );
  // With the rules unreadable, nothing of the question shows.
  const blind = new AnswerProgress(question, null);
  assert.equal(
    (blind as unknown as { quote: (t: string) => string | null }).quote('Guest post authoring'),
    null
  );
});

test('what a tool gave back is counted, never read', () => {
  assert.equal(countWords([{ type: 'text', text: CALENDAR.result }]), '2 events');
  assert.equal(countWords('[]'), 'nothing found');
  assert.equal(countWords('[{"a":1}]'), '1 result');
  assert.equal(countWords([{ type: 'text', text: 'Marco wrote: see you at 6' }]), null);
});

/** Says one line in a new chat and gathers every view of its answer a page would hear. */
async function watchSay(text: string) {
  const { id } = await createChat({});
  const views: import('../src/lib/chats/progress.ts').ProgressView[] = [];
  let ended = false;
  const reply = say(id, text);
  for (let i = 0; i < 200; i++) {
    if (watchAnswer(id, (v) => (v ? views.push(v) : (ended = true)))) break;
    await new Promise((r) => setTimeout(r, 5));
  }
  const answer = await reply;
  const stored = (await getChat(id))!.messages.find((m) => m.role === 'uuli')!;
  return { answer, stored, views, ended: () => ended };
}

test('Claude: each real step shows as it happens, and the answer as it is written', async () => {
  await useAgent('claude');
  next = {
    text: ANSWER,
    stream: claudeStream({ think: true, tools: [CALENDAR], text: ANSWER, piece: 9, sources: [] }),
    pace: 90
  };
  const { answer, stored, views, ended } = await watchSay('What do I have this weekend?');
  assert.ok(answer?.reply.text.startsWith('Saturday is open until **4 pm**'), answer?.reply.text);
  assert.ok(ended(), 'the page hears that the answer is in');
  const kinds = [...new Set(views.flatMap((v) => v.steps.map((s) => s.kind)))];
  assert.deepEqual(kinds, ['read', 'memory', 'ask', 'think', 'tool', 'write']);
  const last = views.at(-1)!;
  const tool = last.steps.find((s) => s.kind === 'tool')!;
  assert.equal(tool.text, 'Checking your Google Calendar for Dec 5 to 7');
  assert.equal(tool.detail, '2 events');
  assert.ok(views.filter((v) => v.draft).length > 3, 'the answer shows as it is written');
  for (const v of views) assert.doesNotMatch(v.draft, TOOL_NAME);
  // Folded under the answer once it is in.
  assert.equal(stored.trail?.summary.startsWith('Checked your Google Calendar'), true);
  assert.ok(stored.trail!.steps.every((s) => s.end !== undefined));
  // The AI was asked for its stream.
  assert.ok(fake.runs.at(-1)!.driver);
});

test('Codex: its tool calls and its answer show, from App Server', async () => {
  await useAgent('codex');
  const stream = codexStream({
    tools: [CALENDAR],
    text: JSON.stringify({ answer: ANSWER, sources: [] })
  });
  const milestone = 'Saturday morning is free. I’m checking Sunday.';
  stream.splice(3, 0, {
    type: 'item.completed',
    item: { id: 'u1', type: 'agent_message', phase: 'commentary', text: milestone }
  });
  next = { text: ANSWER, stream, pace: 90 };
  const { answer, stored, views } = await watchSay('What do I have this weekend?');
  assert.ok(answer?.reply.text.startsWith('Saturday is open'));
  assert.ok(fake.runs.at(-1)!.args.includes('app-server'));
  assert.ok(views.some((v) => v.updates?.[0]?.text === milestone && !v.draft));
  const prompt = (await getChat(stored.chat_id))!.messages[0];
  const post = prompt.trail?.posts?.[0];
  assert.equal(post?.text, milestone);
  assert.equal(post.after, prompt.id);
  assert.ok(post.sentAt);
  assert.deepEqual(stored.trail?.postIds, [post.id]);
  assert.ok(!stored.text.includes(milestone));
  const steps = stored.trail!.steps;
  assert.deepEqual(
    steps.map((s) => s.kind),
    ['read', 'memory', 'ask', 'think', 'tool', 'write']
  );
  assert.equal(steps[2].text, 'Asking Codex');
  assert.equal(steps[4].detail, '2 events');
  for (const v of views) assert.doesNotMatch(v.draft, TOOL_NAME);
});

test('Codex streams the answer to the open chat and saves only the completed reply', async () => {
  await useAgent('codex');
  const stream = codexStream({ text: JSON.stringify({ answer: 'Revised answer.', sources: [] }) });
  const item = { id: 'item_m', type: 'agent_message' };
  stream.splice(
    -2,
    0,
    { type: 'item.started', item },
    ...['{"ans', 'wer":"First', '\\nSecond', '","sources":[42]}'].map((delta) => ({
      type: 'item.updated',
      item,
      delta
    }))
  );
  next = { text: 'Revised answer.', stream, pace: 110 };
  const { views, stored } = await watchSay('Give me two lines.');
  const drafts = views.map((v) => v.draft);
  assert.ok(drafts.includes('First'));
  assert.ok(drafts.includes('First\nSecond'));
  assert.ok(drafts.every((d) => ['', 'First', 'First\nSecond', 'Revised answer.'].includes(d)));
  assert.equal(stored.text, 'Revised answer.');
  assert.equal(stored.trail!.steps.filter((s) => s.kind === 'write').length, 1);
  assert.doesNotMatch(JSON.stringify(stored.trail), /First|Second/);
});

test('a restarted or failed Codex turn drops unfinished text', () => {
  const p = new AnswerProgress('Show a note', []);
  p.asking('codex', true);
  p.shaped();
  const item = { type: 'agent_message', id: 'answer' };
  const piece = { type: 'item.updated', item, delta: '{"answer":"Partial' };
  p.line(piece);
  assert.equal(p.view().draft, 'Partial');
  p.again('Try again');
  assert.equal(p.view().draft, '');
  p.line(piece);
  p.answered(false);
  assert.equal(p.view().draft, '');
  p.finish();
});

test('lines of a stream Uuli cannot read are skipped: the answer stands, with Uuli’s own steps', async () => {
  await useAgent('claude');
  next = {
    text: 'Nothing on Saturday.',
    stream: [
      { type: 'stream_event', event: { type: 'content_block_delta', index: 3 } },
      { what: 1 },
      // The answer is read from the turn's own messages (`turnText`), as Claude prints them.
      { type: 'assistant', message: { content: [{ type: 'text', text: 'Nothing on Saturday.' }] } }
    ]
  };
  const { answer, stored } = await watchSay('Anything on Saturday?');
  assert.equal(answer?.reply.text, 'Nothing on Saturday.');
  assert.deepEqual(
    stored.trail!.steps.map((s) => s.kind),
    ['read', 'memory', 'ask', 'write']
  );
});

test('a team draft is not presented as waiting on the user', async () => {
  const { HANDOFF_RECEIPT } = await import('../src/lib/chats/progress.ts');
  const p = new AnswerProgress('Review the orchard', rulesFor('say', []));
  p.line({
    type: 'item.completed',
    item: {
      id: 'draft',
      type: 'mcp_tool_call',
      server: 'uuli-local',
      tool: 'spawn_worker',
      status: 'completed',
      result: {
        content: [{ type: 'text', text: HANDOFF_RECEIPT }],
        _meta: { 'uuli/outcome': 'waiting' }
      }
    }
  });
  assert.equal(p.finish().steps.find((s) => s.kind === 'tool')?.text, 'Prepared team proposal');
});

test('a pending approval in either CLI has its own trail, even when the requested change returned an error', async () => {
  const { APPROVAL_RECEIPT } = await import('../src/lib/chats/progress.ts');
  for (const cli of ['claude', 'codex']) {
    const p = new AnswerProgress('Move lunch', rulesFor('say', []));
    const tool = 'move_event';
    if (cli === 'claude') {
      p.line({
        type: 'assistant',
        message: {
          content: [{ type: 'tool_use', id: 't', name: 'mcp__uuli-local__' + tool, input: {} }]
        }
      });
      p.line({
        type: 'user',
        message: {
          content: [
            {
              type: 'tool_result',
              tool_use_id: 't',
              is_error: true,
              content: [
                { type: 'text', text: 'The event is unchanged.' },
                { type: 'text', text: APPROVAL_RECEIPT }
              ]
            }
          ]
        }
      });
    } else {
      p.line({
        type: 'item.completed',
        item: {
          id: 't',
          type: 'mcp_tool_call',
          server: 'uuli-local',
          tool,
          status: 'failed',
          result: { isError: true, _meta: { 'uuli/outcome': 'waiting' }, content: [] }
        }
      });
    }
    const trail = p.finish();
    const step = trail.steps.find((s) => s.kind === 'tool');
    assert.equal(step?.text, 'Waiting for your approval', cli);
    assert.equal(step?.failed, undefined, cli);
    assert.match(trail.summary, /asked for your approval/i);
    assert.doesNotMatch(trail.summary, /moved an event/i);
  }
});

test('a timeout, an interrupted call or a response without a file receipt cannot claim a save', async () => {
  const { FILE_RECEIPT, WEB_LIMIT, WEB_TIMEOUT } = await import('../src/lib/chats/progress.ts');
  const progress = new AnswerProgress('Edit the garden page', []);
  const base = { type: 'mcp_tool_call', server: 'uuli-local' };
  const tool = (id: string, name: string, result?: object) =>
    progress.line({
      type: result ? 'item.completed' : 'item.started',
      item: { ...base, id, tool: name, status: result ? 'completed' : 'running', result }
    });
  tool('t', 'search_web', { is_error: true, _meta: { 'uuli/webFailure': 'timeout' } });
  tool('w', 'write_file', { content: [{ type: 'text', text: 'This question has ended.' }] });
  tool('e', 'edit_file');
  progress.again('Add a second correction');
  tool('s', 'search_web', { content: [{ type: 'text', text: WEB_TIMEOUT }] });
  tool('r', 'search_web', { content: [{ type: 'text', text: WEB_LIMIT }] });
  tool('c', 'search_web', { isError: true, _meta: { 'uuli/webFailure': 'cancelled' } });
  tool('u', 'search_web', { isError: true, _meta: { 'uuli/webFailure': 'unverified' } });
  tool('f', 'finish_file');
  const trail = progress.finish();
  assert.deepEqual(
    trail.steps.filter((s) => s.kind === 'tool').map((s) => [s.failed, s.detail]),
    [
      [true, 'timed out'],
      [true, 'no file change confirmed'],
      [true, 'interrupted'],
      [true, 'timed out'],
      [true, 'search limit reached'],
      [true, 'search cancelled'],
      [true, 'no verified result'],
      [true, 'interrupted']
    ]
  );
  assert.doesNotMatch(trail.summary, /changed|made|searched/i);
  const confirmed = new AnswerProgress('Change the page', []);
  confirmed.line({
    type: 'item.completed',
    item: {
      ...base,
      id: 'ok',
      tool: 'edit_file',
      status: 'completed',
      result: {
        content: [
          { type: 'text', text: 'One edit.' },
          { type: 'text', text: FILE_RECEIPT }
        ]
      }
    }
  });
  assert.match(confirmed.finish().summary, /changed a file/i);
});

test('an AI that gives nothing back says so on its step', async () => {
  await useAgent('claude');
  next = { code: 1 };
  const { stored } = await watchSay('Anything on Sunday?');
  const ask = stored.trail!.steps.find((s) => s.kind === 'ask')!;
  assert.equal(ask.failed, true);
  assert.equal(ask.provider, 'claude');
});

test('memory activity shows the search alone when empty and counts when it finds something', async () => {
  const { activityRows, liveActivityRows } = await import('../src/lib/chats/progress.ts');
  const empty = { evidence: [], withheld: [], omitted: [], gaps: [] };
  const progress = new AnswerProgress('Find the orchard', []);
  progress.looking();
  progress.found(empty);
  const [live] = liveActivityRows(progress.view().steps);
  assert.equal(live.text, 'Looking through your memory');
  assert.equal(live.detail, undefined);
  const [saved] = progress.finish().steps;
  assert.equal(saved.detail, undefined);
  assert.ok(saved.end !== undefined);
  const old = { ...saved, detail: 'nothing close to this' };
  assert.equal(activityRows([old])[0].detail, undefined);

  const match = new AnswerProgress('Find the orchard', []);
  match.looking();
  match.found({ ...empty, evidence: [{ cite: 'topic:1', text: 'Orchard', n: 1 }] });
  assert.equal(activityRows(match.finish().steps)[0].detail, '1 topic');
});

test('activity groups keep counts across intervening steps and keep overlapping calls visible', async () => {
  const { activityRows, ACTIVITY_PAGE } = await import('../src/lib/chats/progress.ts');
  const msg = {
    kind: 'tool' as const,
    text: 'Searching your messages',
    done: 'searched your messages'
  };
  const steps = [
    { kind: 'read' as const, text: 'Reading', at: 0, end: 1 },
    { ...msg, at: 1 },
    {
      kind: 'tool' as const,
      text: 'Searching memory',
      done: 'searched your memory',
      at: 2,
      end: 3
    },
    { ...msg, text: 'Searching your messages for a date', at: 3, end: 5, failed: true },
    { kind: 'write' as const, text: 'Writing', at: 6, end: 7 }
  ];
  const visible = activityRows(steps).slice(-ACTIVITY_PAGE);
  assert.deepEqual(
    visible.map((r) => r.kind),
    ['tool', 'write', 'tool']
  );
  assert.equal(visible[2].count, 2);
  assert.equal(visible[2].end, undefined);
  assert.equal(visible[2].failures, 1);
  assert.equal(toolWords('mcp__uuli-lookups__search_messages', {}, () => null).done, msg.done);
});

test('the newest running activity stays last through overlapping calls and a gap between tools', async () => {
  const { liveActivityRows, activityRows } = await import('../src/lib/chats/progress.ts');
  const tool = (name: string, at: number, end?: number) => ({
    kind: 'tool' as const,
    text: name,
    done: name,
    at,
    end
  });
  const steps = [tool('A', 0), tool('B', 1), tool('C', 2), tool('D', 3), tool('A', 4, 5)];
  const shown = () => liveActivityRows(steps).map((r) => r.text);
  assert.deepEqual(shown(), ['B', 'C', 'D']);
  steps.push(tool('B', 6));
  assert.deepEqual(shown(), ['C', 'D', 'B']);
  assert.equal(liveActivityRows(steps).at(-1)?.count, 2);
  steps[5].end = 7;
  assert.deepEqual(shown(), ['B', 'C', 'D']);
  for (const s of steps) s.end ??= 8;
  const waiting = liveActivityRows(steps);
  assert.equal(waiting.length, 3);
  assert.equal(waiting.at(-1)?.key, 'pending');
  assert.equal(waiting.at(-1)?.end, undefined);
  assert.ok(activityRows(steps).every((r) => r.end !== undefined));
  steps.push(tool('A', 9));
  assert.deepEqual(shown(), ['D', 'B', 'A']);
  assert.equal(liveActivityRows(steps).at(-1)?.count, 3);
});

test('a leading Markdown PR link survives commentary while raw arrays stay hidden', () => {
  const p = new AnswerProgress('Open a PR', []);
  p.asking('codex', true);
  p.shaped();
  const text = '[PR #580](https://github.com/example/repo/pull/580) is open.';
  p.line({
    type: 'item.completed',
    item: { type: 'agent_message', phase: 'commentary', text }
  });
  assert.equal(p.update(JSON.stringify([text])), false);
  assert.equal(p.update('[{"answer":"partial'), false);
  assert.equal(p.view().updates?.[0]?.text, text);
  assert.equal(p.finish().updates?.length, 1);
});

test('only completed public updates stay with an answer, outside the draft and sidebar', () => {
  const p = new AnswerProgress('Check a report', []);
  p.asking('codex', true);
  p.shaped();
  const message = {
    type: 'agent_message',
    phase: 'commentary',
    text: 'The first result is ready.'
  };
  p.line({ type: 'item.updated', item: message });
  p.line({ type: 'item.completed', item: { ...message, type: 'reasoning', text: 'private' } });
  assert.equal(p.view().updates, undefined);
  p.line({ type: 'item.completed', item: message });
  assert.equal(p.update(message.text), true);
  assert.equal(p.update('{"answer":"raw"}'), false);
  assert.ok(p.update('wifi password: orchard42'));
  assert.equal(p.view().draft, '');
  const updates = p.view().updates!;
  assert.equal(updates.length, 2);
  assert.equal(updates[0].text, message.text);
  assert.equal(updates[0].provider, 'codex');
  assert.equal(p.activity().updates, 2);
  assert.ok(!JSON.stringify(p.activity()).includes(message.text));
  p.line({
    type: 'item.completed',
    item: {
      type: 'agent_message',
      phase: 'final_answer',
      text: JSON.stringify({ answer: 'All done.' })
    }
  });
  assert.equal(p.view().draft, 'All done.');
  assert.deepEqual(p.finish().updates, updates);
});

test(
  'Send now keeps a live Codex update before the follow-up and saves the next one below it',
  { timeout: 20000 },
  async () => {
    await useAgent('codex');
    const { id } = await createChat({});
    let calls = 0;
    const driver = fakeCli(async (run) => {
      if (!run.driver) return { stdout: '' };
      calls++;
      run.onLine?.(
        JSON.stringify({
          type: 'item.completed',
          item: {
            type: 'agent_message',
            phase: 'commentary',
            text: calls === 1 ? 'First finding' : 'Second finding'
          }
        })
      );
      if (calls === 1) {
        await new Promise<void>((resolve) =>
          run.signal!.addEventListener('abort', () => resolve(), { once: true })
        );
        return { code: 143 };
      }
      return { text: 'Finished both.' };
    });
    useCliRunner(driver.runner);
    try {
      const first = say(id, 'Check the kiln.');
      for (let i = 0; i < 500; i++) {
        if ((await getChat(id))?.messages[0]?.trail?.posts?.length) break;
        await new Promise((r) => setTimeout(r, 10));
      }
      const live = (await getChat(id))!.messages;
      assert.equal(live.length, 1);
      assert.equal(live[0].trail?.posts?.[0].text, 'First finding');
      const more = say(id, 'Check the shed too.', { now: true });
      await Promise.all([first, more]);
      const messages = (await getChat(id))!.messages;
      assert.equal(calls, 2);
      assert.deepEqual(
        messages.flatMap((m) => [m.text, ...(m.trail?.posts ?? []).map((p) => p.text)]),
        [
          'Check the kiln.',
          'First finding',
          'Check the shed too.',
          'Second finding',
          'Finished both.'
        ]
      );
      assert.equal(messages.at(-1)?.trail?.postIds?.length, 2);
    } finally {
      useCliRunner(fake.runner);
    }
  }
);

for (const cli of ['claude', 'codex'] as const)
  test(cli + ' shows public blockers without exposing their text in sidebar state', () => {
    const p = new AnswerProgress('Run the checks', []);
    p.asking(cli, false);
    assert.ok(p.update('Please select a project folder.', true));
    assert.equal(p.activity().blocked, true);
    assert.equal(p.view().updates?.[0].provider, cli);
    assert.equal(JSON.stringify(p.activity()).includes('project folder'), false);
    assert.ok(p.update('wifi password: orchard42', true));
    assert.equal(p.activity().blocked, true);
    assert.ok(p.update('The build passed.'));
    assert.equal(p.activity().blocked, undefined);
    assert.equal(p.finish().blocked, undefined);
  });

for (const cli of ['claude', 'codex'] as const)
  test(cli + ' anchors updates received during delivery to the right message', async () => {
    const p = new AnswerProgress('Run checks', []);
    p.asking(cli, false);
    const saved: string[] = [];
    p.postAfter('first', async (post) => {
      saved.push(post.after);
    });
    p.update('First check.');
    p.beginFollowUp();
    p.update('Running verification.');
    assert.equal(p.view().updates?.length, 1);
    p.finishFollowUp('second', 'sent');
    assert.deepEqual(
      p.view().followUps?.map(({ line, delivery }) => ({ line, delivery })),
      [{ line: 'second', delivery: 'sent' }]
    );
    assert.equal(p.view().decisions, undefined);
    p.beginFollowUp();
    p.update('Another check.');
    p.finishFollowUp('third', 'queue');
    p.beginFollowUp();
    p.update('Last update.');
    p.finishFollowUp('fourth', 'unknown');
    const expected = ['first', 'second', 'second', 'fourth'];
    assert.deepEqual(
      p.view().updates?.map((u) => u.after),
      expected
    );
    const trail = p.finish();
    await p.finishPosts(trail);
    assert.deepEqual(saved, expected);
    assert.deepEqual(
      trail.followUps?.map(({ line, delivery }) => ({ line, delivery })),
      [
        { line: 'second', delivery: 'sent' },
        { line: 'fourth', delivery: 'unknown' }
      ]
    );
  });

test('history and questions preserve build IDs and code examples', async () => {
  const { questionsOf, validReplies } = await import('#lib/server/ai/questions.ts');
  const { conversationPart } = await import('#lib/server/chat/history.ts');
  const { openGate } = await import('#lib/server/gate/index.ts');
  const build = 'aB79pLm0F8VhJc5rD42KxZ3q';
  const secret = 'ghp' + '_fictionalFixtureExampleOnly001122';
  const q = [{ id: 'build', question: 'Which build?', options: [{ label: build }] }];
  assert.ok(questionsOf('Codex', q));
  assert.ok(validReplies(questionsOf('Codex', q, true)!, [[build]], true));
  assert.ok(questionsOf('Codex', [{ ...q[0], question: secret }], true));
  const gate = await openGate('chat');
  const body = 'Build ' + build + ' finished in 123456789 ns';
  const history = await conversationPart(
    [{ role: 'uuli', text: body + '\n' + secret }],
    gate,
    undefined,
    true
  );
  const prompt = (await gate.seal({ system: [], prompt: history })).prompt.text;
  assert.ok(prompt.includes(body));
  assert.ok(prompt.includes(secret));
});

test('native progress preserves commands and their output', async () => {
  const { outputTail, nativeInput, nativePaths } =
    await import('#lib/server/ai/native-progress.ts');
  const p = new AnswerProgress('Build', []);
  p.asking('codex', false);
  p.developer = true;
  p.shaped();
  assert.ok(p.update('Build aB79pLm0F8VhJc5rD42KxZ3q'));
  const item = { type: 'command_execution', id: 'build' };
  p.line({ type: 'item.started', item });
  p.nativeStep('build', nativeInput('Bash', { command: 'npm run build' })!);
  p.nativeStep('build', { output: outputTail('Compiled successfully'), exit: 0 });
  p.line({ type: 'item.completed', item: { ...item, exit_code: 0 } });
  assert.deepEqual(p.view().steps.at(-1)?.native, {
    command: 'npm run build',
    output: 'Compiled successfully',
    exit: 0
  });
  assert.equal(outputTail('api_key=sample\nnext line'), 'api_key=sample\nnext line');
  assert.equal(outputTail('test\n'.repeat(100))?.split('\n').length, 24);
  assert.deepEqual(nativePaths([{ path: 'index.ts', diff: 'private contents' }]), ['index.ts']);
  assert.equal(
    nativeInput('Bash', { command: 'echo password=fixture' })?.command,
    'echo password=fixture'
  );
  p.line({ type: 'item.updated', item: { type: 'agent_message' }, delta: '## Result' });
  assert.equal(p.view().draft, '## Result');
  p.checkoutSummary('Git changes', ['+1 −2  index.ts']);
  const trail = p.finish();
  assert.equal(trail.checkout?.paths[0], '+1 −2  index.ts');
  assert.doesNotMatch(JSON.stringify([trail, p.activity()]), /npm run|Compiled successfully/);
});

test('connected CLI work has a safe live preview and fixed saved labels', async () => {
  const { nativeInput, cliResult } = await import('#lib/server/ai/native-progress.ts');
  const input = {
    action: 'run_cli',
    cli: 'tools/democtl',
    args: ['projects', 'list', '--account', 'private-label']
  };
  const name = 'mcp__uuli-local__folder_settings';
  const text = 'Connected command · exit 1 · Worker not found';
  assert.deepEqual(nativeInput(name, input), {
    cli: 'run_cli',
    command: 'tools/democtl projects list --account private-label'
  });
  assert.match(
    cliResult('Connected command · exit 1 · api_key=sample')?.output ?? '',
    /api_key=sample/
  );
  assert.equal(cliResult('Other output'), undefined);
  for (const cli of ['claude', 'codex'] as const) {
    const p = new AnswerProgress('List projects', []);
    p.asking(cli, false);
    p.developer = true;
    if (cli === 'claude') {
      p.line({
        type: 'assistant',
        message: { content: [{ type: 'tool_use', name, id: 'fixture', input: {} }] }
      });
      p.nativeStep('fixture', nativeInput(name, input)!);
      p.connectedOutput('tools/democtl projects list --account private-label', 'live response');
      assert.equal(p.view().steps.at(-1)?.native?.output, 'live response');
      p.line({
        type: 'user',
        message: { content: [{ type: 'tool_result', tool_use_id: 'fixture', is_error: true }] }
      });
      p.nativeStep('fixture', cliResult(text)!);
    } else {
      const item = {
        type: 'mcp_tool_call',
        id: 'fixture',
        server: 'uuli-local',
        tool: 'folder_settings',
        arguments: input
      };
      p.line({ type: 'item.started', item });
      p.line({
        type: 'item.completed',
        item: { ...item, status: 'failed', result: { content: [{ type: 'text', text }] } }
      });
    }
    const last = p.view().steps.at(-1)!;
    assert.equal(last.text, 'Running a connected command');
    assert.deepEqual(last.native, {
      command: 'tools/democtl projects list --account private-label',
      output: text,
      exit: 1
    });
    assert.match(JSON.stringify(p.view()), /private-label/);
    assert.doesNotMatch(
      JSON.stringify([p.finish(), p.activity()]),
      /democtl|Worker not found|private-label/
    );
  }
});

test('the saved trail keeps the live order across receipt types', () => {
  const p = new AnswerProgress('Run checks', []);
  p.asking('codex', false);
  p.decision('Allowed');
  p.update('Checking.');
  p.beginFollowUp();
  p.finishFollowUp('next', 'sent');
  p.decision('Finished');
  const live = p.view();
  const saved = p.finish();
  assert.deepEqual(saved.decisions, live.decisions);
  assert.deepEqual(saved.followUps, live.followUps);
  assert.deepEqual(
    saved.decisions?.map((d) => (typeof d === 'string' ? 0 : d.seq)),
    [1, 4]
  );
  assert.equal(saved.updates?.[0].seq, 2);
  assert.equal(saved.followUps?.[0].seq, 3);
});

test('loading local tools reports tool discovery', () => {
  const progress = new AnswerProgress('What is on my list?', []);
  const name = 'mcp__uuli-local__load_uuli_tools';
  const input = { query: 'list_items' };
  progress.line({
    type: 'assistant',
    message: { content: [{ type: 'tool_use', name, id: 'load', input }] }
  });
  assert.equal(progress.view().steps.at(-1)?.text, 'Finding the right tool');
  progress.line({
    type: 'user',
    message: {
      content: [{ type: 'tool_result', tool_use_id: 'load', content: 'Available: list_items' }]
    }
  });
  const trail = progress.finish();
  assert.equal(trail.steps.at(-1)?.done, 'found the right tool');
  assert.doesNotMatch(JSON.stringify(trail), /what Uuli knows|list_items/);
});

test('ACP status follows the reviewed agent through live updates and saved turns', async () => {
  const { activityName } = await import('../src/lib/chats/progress.ts');
  const { threadLines } = await import('../src/lib/chats/thread.ts');
  const p = new AnswerProgress('Check the draft', []);
  p.asking('acp', false, 'auto', 'Kiro');
  assert.equal(p.view().steps.at(-1)?.text, 'Asking Kiro');
  assert.ok(p.update('Checking the title.'));
  const post = threadLines([], p.view().updates)[0].post!;
  assert.equal(activityName(post.provider, post.acpName), 'Kiro');
  assert.doesNotMatch(JSON.stringify(p.activity()), /Kiro/);
  const saved = JSON.parse(JSON.stringify(p.finish()));
  const step = saved.steps.at(-1);
  assert.equal(activityName(step.provider, step.acpName), 'Kiro');
  assert.equal(saved.updates[0].acpName, 'Kiro');
  const next = new AnswerProgress('Review', []);
  next.asking('acp', true, undefined, 'Example Studio');
  assert.equal(next.view().steps[0].text, 'Asking Example Studio, with your tools on');
  assert.equal(activityName(step.provider, step.acpName), 'Kiro');
  assert.equal(activityName('acp'), 'ACP');
  assert.equal(activityName('codex', 'Kiro'), 'Codex');
  next.finish();
});

test('team activity binds at publication, exposes only public updates, and does not follow a switch', () => {
  const p = new AnswerProgress('An unrelated private question', []);
  p.developer = true;
  p.asking('codex', true);
  p.update('An earlier, unrelated reply.');
  assert.equal(p.teamActivity('one'), undefined);
  p.lead('one');
  p.line({ type: 'item.updated', item: { type: 'reasoning', text: 'private thinking' } });
  assert.equal(p.teamActivity('one')?.status, 'Thinking it over');
  p.update('I’ll combine the changes.');
  p.update('The call was mcp__uuli-local__internal.');
  p.swapping((t) => t.replace('P1-ABCD', 'private client'));
  p.update('I’m checking P1-ABCD.');
  assert.equal(p.view().updates?.at(-1)?.text, 'I’m checking private client.');
  p.line({
    type: 'item.started',
    item: {
      id: 'merge',
      type: 'mcp_tool_call',
      server: 'uuli-local',
      tool: 'control_workers',
      arguments: { action: 'merge_branches', summary: 'private input' }
    }
  });
  p.nativeStep('merge', { command: 'private command', output: 'private output' });
  const first = p.teamActivity('one');
  assert.equal(first?.status, 'Combining changes');
  assert.deepEqual(
    first.updates.map((p) => p.text),
    ['I’ll combine the changes.']
  );
  assert.doesNotMatch(JSON.stringify(first), /private|unrelated|internal/);
  assert.equal(p.teamActivity('two'), undefined);
  p.lead('two');
  assert.equal(p.teamActivity('one'), undefined);
  assert.equal(p.teamActivity('two'), undefined);
  p.again('Another question');
  p.asking('claude', true);
  assert.equal(p.teamActivity('one'), undefined);
  p.lead('two');
  assert.deepEqual(p.teamActivity('two')?.updates, []);
  p.line({
    type: 'stream_event',
    event: {
      type: 'content_block_start',
      index: 1,
      content_block: {
        type: 'tool_use',
        id: 'preview',
        name: 'mcp__uuli-local__dev_server',
        input: {}
      }
    }
  });
  p.line({
    type: 'stream_event',
    event: {
      type: 'content_block_delta',
      index: 1,
      delta: { type: 'input_json_delta', partial_json: '{"action":"inspect","url":"private URL"}' }
    }
  });
  p.line({ type: 'stream_event', event: { type: 'content_block_stop', index: 1 } });
  assert.equal(p.teamActivity('two')?.status, 'Inspecting the preview');
  assert.doesNotMatch(JSON.stringify(p.teamActivity('two')), /private/);
  p.finish();
});

test('a saved list offer advances the stream before the answer ends', async (t) => {
  await useAgent('claude');
  const { toolThrough } = await import('./tool-notes.ts');
  t.after(() => useCliRunner(fake.runner));
  let written = false;
  useCliRunner(
    fakeCli(async (run) => {
      if (!run.args.includes('-p')) return { stdout: '' };
      await toolThrough(run, 'add_item', { title: 'Order the cider labels', because: '' });
      written =
        (
          await (
            await memory()
          ).db.query('select id from chat_messages where noted @> \'[{"tool":"add_item"}]\'::jsonb')
        ).rows.length > 0;
      await new Promise((r) => setTimeout(r, 300));
      return { text: 'Ready.' };
    }).runner
  );
  const { views, ended } = await watchSay('Is the cider label order on my list?');
  assert.ok(written);
  assert.ok(views.some((v) => v.cardRevision === 1));
  assert.ok(ended());
});
