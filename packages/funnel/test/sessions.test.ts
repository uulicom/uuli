// Whole AI sessions and the user's own AI notes (2026-11-27). Every session, person and line
// below is made up.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  notePassages,
  ownAiNotes,
  ownText,
  readClaudeSession,
  readCodexSession,
  readPromptHistory,
  readSessions
} from '../src/sessions/index.ts';
import { tempHome } from './helpers.ts';

let home: string;
let cleanup: () => void;
let project: string;

const line = (o: unknown) => JSON.stringify(o);
const at = '2026-11-20T10:00:00.000Z';
const typed = (content: unknown, extra: Record<string, unknown> = {}) =>
  line({
    type: 'user',
    entrypoint: 'cli',
    timestamp: at,
    origin: { kind: 'human' },
    promptSource: 'typed',
    message: { role: 'user', content },
    ...extra
  });
const ai = (...parts: unknown[]) =>
  line({ type: 'assistant', timestamp: at, message: { role: 'assistant', content: parts } });
const say = (text: string) => ({ type: 'text', text });
const toolUse = (id: string, name: string) => ({ type: 'tool_use', id, name, input: {} });
const result = (id: string, content: string, extra: Record<string, unknown> = {}) =>
  line({
    type: 'user',
    entrypoint: 'cli',
    timestamp: at,
    message: {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: id, content, ...extra }]
    },
    ...extra
  });

function write(dir: string, name: string, lines: string[]): string {
  const path = join(dir, name);
  writeFileSync(path, lines.join('\n') + '\n');
  return path;
}

before(() => {
  ({ home, cleanup } = tempHome());
  project = join(home, '.claude', 'projects', '-Users-mara-code-tidepool');
  mkdirSync(project, { recursive: true });
});
after(() => cleanup());

test('a typed line keeps the AI prose before it; tool output and reasoning are never read', async () => {
  const path = write(project, 'plain.jsonl', [
    typed('Make the export run nightly'),
    ai(
      { type: 'thinking', thinking: 'HIDDEN REASONING' },
      say('Two ways: A, cron. B, a queue. I suggest B.'),
      toolUse('t1', 'Bash')
    ),
    result('t1', 'TOOL OUTPUT with a file listing'),
    ai(say('Which do you want?')),
    typed('go with A, fewer moving parts')
  ]);
  const r = await readClaudeSession(path);
  assert.equal(r.automated, false);
  assert.deepEqual(
    r.moments.map((m) => m.kind),
    ['said', 'said']
  );
  const second = r.moments[1];
  assert.ok(second.kind === 'said');
  assert.equal(second.text, 'go with A, fewer moving parts');
  assert.equal(second.before, 'Two ways: A, cron. B, a queue. I suggest B. Which do you want?');
  const all = JSON.stringify(r.moments);
  assert.ok(!all.includes('HIDDEN REASONING'));
  assert.ok(!all.includes('TOOL OUTPUT'));
});

test('injected lines are dropped: reminders, notices, other agents, meta and summaries', async () => {
  const path = write(project, 'injected.jsonl', [
    typed('<system-reminder>Contents of CLAUDE.md: always use tabs</system-reminder>', {
      origin: undefined,
      promptSource: undefined,
      isMeta: true
    }),
    typed('<task-notification>build finished</task-notification>', {
      origin: { kind: 'task-notification' },
      promptSource: 'system'
    }),
    typed('[Subagent hand-back] report text', { origin: { kind: 'peer' }, promptSource: 'system' }),
    typed('Summary of the earlier conversation', { isCompactSummary: true }),
    typed('Ship it. <system-reminder>Memory: prefers tabs</system-reminder>')
  ]);
  const r = await readClaudeSession(path);
  assert.equal(r.moments.length, 1);
  assert.ok(r.moments[0].kind === 'said');
  assert.equal(r.moments[0].text, 'Ship it.');
  assert.equal(r.stats.injected, 4);
});

test('pasted blocks and fenced code stay out, typed examples stay in', async () => {
  const many = Array.from({ length: 40 }, (_, i) => `log line ${i}`).join('\n');
  const path = write(project, 'pasted.jsonl', [
    typed(many),
    typed('Why does this fail?\n```\nconst x = 1;\n```'),
    typed('my key is sk-ant-' + 'api03-abcdefghijklmnopqrstuvwxyz0123456789ABCD'),
    typed('<pasted_content id="1">someone else wrote this</pasted_content> what do you think?')
  ]);
  const r = await readClaudeSession(path);
  assert.deepEqual(
    r.moments.map((m) => (m.kind === 'said' ? m.text : m.kind)),
    [
      'Why does this fail?',
      'my key is sk-ant-' + 'api03-abcdefghijklmnopqrstuvwxyz0123456789ABCD',
      'what do you think?'
    ]
  );
  assert.equal(r.stats.pasted, 1);
  assert.equal(r.stats.secret, 0);
});

test('a choice in a question records the options, the recommendation and the pick', async () => {
  const path = write(project, 'choice.jsonl', [
    ai(say('A decision before I build it.'), toolUse('q1', 'AskUserQuestion')),
    result('q1', 'answered', {
      toolUseResult: {
        questions: [
          {
            question: 'Where should drafts live?',
            header: 'Drafts',
            multiSelect: false,
            options: [
              { label: 'A local folder (Recommended)', description: '' },
              { label: 'The cloud', description: '' }
            ]
          }
        ],
        answers: { 'Where should drafts live?': 'The cloud' },
        annotations: { 'Where should drafts live?': { notes: 'I work on two laptops' } }
      }
    })
  ]);
  const [m] = (await readClaudeSession(path)).moments;
  assert.deepEqual(m, {
    kind: 'chose',
    question: 'Where should drafts live?',
    options: ['A local folder', 'The cloud'],
    recommended: 'A local folder',
    picked: ['The cloud'],
    note: 'I work on two laptops',
    before: 'A decision before I build it.',
    at
  });
});

test('a tool call the user sent back, with what they said, and a stopped reply', async () => {
  const path = write(project, 'declined.jsonl', [
    ai(say('I will delete the old builds.'), toolUse('b1', 'Bash')),
    result(
      'b1',
      "The user doesn't want to proceed with this tool use. To tell you how to proceed, the user said:\nkeep the last two",
      { is_error: true }
    ),
    ai(say('Rewriting the whole module now.')),
    typed([{ type: 'text', text: '[Request interrupted by user]' }], {
      origin: undefined,
      promptSource: undefined
    }),
    ai(say('Done.'), toolUse('b2', 'Bash')),
    result('b2', 'Error: exit code 1', { is_error: true })
  ]);
  const r = await readClaudeSession(path);
  assert.deepEqual(
    r.moments.map((m) => [m.kind, m.kind === 'declined' ? [m.tool, m.text] : m.before]),
    [
      ['declined', ['Bash', 'keep the last two']],
      ['stopped', 'Rewriting the whole module now.']
    ]
  );
});

test('a session a program started is not read at all; a subagent line is skipped', async () => {
  const sdk = write(project, 'sdk.jsonl', [
    typed('Run the nightly check', { entrypoint: 'sdk-ts' })
  ]);
  const r = await readClaudeSession(sdk);
  assert.equal(r.automated, true);
  assert.deepEqual(r.moments, []);
  const side = write(project, 'side.jsonl', [
    typed('from a subagent', { isSidechain: true }),
    typed('from me')
  ]);
  assert.equal((await readClaudeSession(side)).moments.length, 1);
});

test('reading from an offset takes only what was added; a half-written line waits', async () => {
  const path = write(project, 'grow.jsonl', [typed('first')]);
  const one = await readClaudeSession(path);
  assert.equal(one.moments.length, 1);
  appendFileSync(path, typed('second') + '\n' + '{"type":"user","mess');
  const two = await readClaudeSession(path, one.end);
  assert.deepEqual(
    two.moments.map((m) => (m.kind === 'said' ? m.text : '')),
    ['second']
  );
  appendFileSync(path, 'age":{"content":"third"},"entrypoint":"cli","timestamp":"' + at + '"}\n');
  const three = await readClaudeSession(path, two.end);
  assert.deepEqual(
    three.moments.map((m) => (m.kind === 'said' ? m.text : '')),
    ['third']
  );
});

test('Codex: typed lines with the prose before, stops, and exec sessions skipped', async () => {
  const dir = join(home, '.codex', 'sessions', '2026', '11', '20');
  mkdirSync(dir, { recursive: true });
  const ev = (type: string, payload: Record<string, unknown>) =>
    line({ timestamp: at, type, payload });
  const path = write(dir, 'rollout-a.jsonl', [
    ev('session_meta', {
      cwd: '/Users/mara/code/tidepool',
      originator: 'codex-tui',
      source: 'cli'
    }),
    ev('response_item', {
      type: 'message',
      role: 'user',
      content: [{ type: 'input_text', text: '<environment_context>x</environment_context>' }]
    }),
    ev('event_msg', { type: 'user_message', message: 'add retries' }),
    ev('response_item', {
      type: 'message',
      role: 'assistant',
      content: [{ type: 'output_text', text: 'Three retries or five?' }]
    }),
    ev('event_msg', { type: 'agent_message', message: 'Three retries or five?' }),
    ev('event_msg', { type: 'user_message', message: 'three' }),
    ev('event_msg', { type: 'turn_aborted', reason: 'interrupted' })
  ]);
  const r = await readCodexSession(path);
  assert.deepEqual(
    r.moments.map((m) => [m.kind, m.kind === 'said' ? m.text : '', m.before]),
    [
      ['said', 'add retries', ''],
      ['said', 'three', 'Three retries or five?'],
      ['stopped', '', '']
    ]
  );
  const exec = write(dir, 'rollout-b.jsonl', [
    ev('session_meta', { originator: 'codex_exec', source: 'exec' }),
    ev('event_msg', { type: 'user_message', message: 'review this diff' })
  ]);
  assert.equal((await readCodexSession(exec)).automated, true);
});

test('readSessions reads every session in a home and totals what it left out', async () => {
  const { sessions, totals } = await readSessions(home);
  assert.ok(sessions.length >= 8);
  assert.ok(totals.automated >= 2);
  assert.ok(
    sessions.every((s) => s.moments.every((m) => !JSON.stringify(m).includes('TOOL OUTPUT')))
  );
});

test('ownText cuts a long line on a word and drops an empty one', () => {
  const long = ownText('word '.repeat(400));
  assert.ok(long.ok && long.text.length <= 1_000 && long.text.endsWith('word'));
  assert.deepEqual(ownText('<command-name>/clear</command-name>'), { ok: false, why: 'empty' });
});

test('the user own AI notes are read from their AI config folders only', async () => {
  writeFileSync(
    join(home, '.claude', 'CLAUDE.md'),
    '# How to write to me\n\n- Answer first.\n- No intensifiers.\n\nKey: sk-ant-' +
      'api03-abcdefghijklmnopqrstuvwxyz0123456789ABCD\n'
  );
  const mem = join(project, 'memory');
  mkdirSync(mem, { recursive: true });
  writeFileSync(join(mem, 'tabs.md'), '---\nname: tabs\n---\n\nPrefers tabs over spaces.\n');
  // A repo's own CLAUDE.md is never read.
  mkdirSync(join(home, 'code', 'tidepool'), { recursive: true });
  writeFileSync(join(home, 'code', 'tidepool', 'CLAUDE.md'), 'Team rule: never read me');
  const { notes, stats } = await ownAiNotes(home);
  assert.deepEqual(
    notes.map((n) => [n.app, n.kind, n.passages]),
    [
      [
        'Claude Code',
        'instructions',
        [
          'How to write to me',
          'Answer first.',
          'No intensifiers.',
          'Key: sk-ant-' + 'api03-abcdefghijklmnopqrstuvwxyz0123456789ABCD'
        ]
      ],
      ['Claude Code', 'memory', ['Prefers tabs over spaces.']]
    ]
  );
  assert.equal(stats.secret, 0);
  assert.ok(!JSON.stringify(notes).includes('Team rule'));
});

test('notePassages leaves out front matter and cuts a long paragraph', () => {
  const { passages } = notePassages('---\na: b\n---\n' + 'long '.repeat(200));
  assert.equal(passages.length, 1);
  assert.ok(passages[0].length <= 600);
});

test('the prompt history keeps typed lines by session, without pastes, commands or a session read whole', async () => {
  const dir = join(home, '.claude-work');
  mkdirSync(dir, { recursive: true });
  const cwd = join(home, 'code', 'tidepool');
  const h = (display: string, sessionId: string, minute: number) =>
    line({
      display,
      pastedContents: {},
      timestamp: Date.parse(at) + minute * 60_000,
      project: cwd,
      sessionId
    });
  const path = join(dir, 'history.jsonl');
  writeFileSync(
    path,
    [
      h('Add a dark mode to the settings page', 's-old', 0),
      h('/clear', 's-old', 1),
      h('!git status', 's-old', 2),
      h('[Pasted text #1 +40 lines]', 's-old', 3),
      h('[Pasted text #2 +12 lines] why does this break on Safari?', 's-old', 4),
      h('token=sk-ant-' + 'api03-abcdefghijklmnopqrstuvwxyz0123456789ABCD', 's-old', 5),
      h('shorter, and put the answer first', 's-old', 6),
      h('this one has its session file', 's-whole', 7)
    ].join('\n') + '\n'
  );
  const codex = join(home, '.codex');
  mkdirSync(codex, { recursive: true });
  writeFileSync(
    join(codex, 'history.jsonl'),
    line({ session_id: 's-codex', ts: Date.parse(at) / 1000, text: 'add retries' }) + '\n'
  );
  const { threads, stats, ends } = await readPromptHistory(home, { skip: new Set(['s-whole']) });
  assert.deepEqual(
    threads.map((t) => [t.cli, t.project, t.lines.map((l) => l.text)]),
    [
      [
        'claude',
        'tidepool',
        [
          'Add a dark mode to the settings page',
          'why does this break on Safari?',
          'token=sk-ant-' + 'api03-abcdefghijklmnopqrstuvwxyz0123456789ABCD',
          'shorter, and put the answer first'
        ]
      ],
      ['codex', 'home folder', ['add retries']]
    ]
  );
  assert.deepEqual(
    { ...stats },
    { files: 2, typed: 5, commands: 2, pasted: 1, secret: 0, inSessions: 1, unparsed: 0 }
  );
  appendFileSync(path, h('one more', 's-old', 8) + '\n');
  const next = await readPromptHistory(home, { from: ends });
  assert.deepEqual(
    next.threads.flatMap((t) => t.lines.map((l) => l.text)),
    ['one more']
  );
});
