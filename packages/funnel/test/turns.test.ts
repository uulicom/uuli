// Every turn the user typed to their AI, and nothing else: not a reply, a tool's output, an
// attachment, a wrapper block, an image, a long paste or a secret, and never a session a program
// ran. Each test writes its own made-up home in a temp folder; the real home is never read.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RawItem } from '@uuli/contract';
import { firstCodexPrompt, readTurns, TURN_MAX_CHARS, TURN_SEP } from '../src/scanners/prompts.ts';
import { agentsScanner } from '../src/scanners/agents.ts';
import { ctxFor, tempHome } from './helpers.ts';

const NOW = new Date('2026-11-18T12:00:00Z');
const DAY = 86_400_000;
const EVERY_TURN = { aiPrompts: true, aiTurns: true };

const line = (o: unknown) => JSON.stringify(o);
const user = (content: unknown, extra: Record<string, unknown> = {}) =>
  line({ type: 'user', entrypoint: 'cli', message: { role: 'user', content }, ...extra });
const prLink = (repo: string, n: number) =>
  line({
    type: 'pr-link',
    prNumber: n,
    prRepository: repo,
    prUrl: `https://github.com/${repo}/pull/${n}`,
    sessionId: 's',
    timestamp: NOW.toISOString()
  });

function session(dir: string, name: string, lines: string[], when = new Date(NOW.getTime() - DAY)) {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, name);
  writeFileSync(path, lines.join('\n') + '\n');
  utimesSync(path, when, when);
}

/** A made-up home, and its Claude projects folder for the tidewick project. */
function home() {
  const t = tempHome();
  const folder = `${t.home.replace(/[/.]/g, '-')}-code-tidewick`;
  return { ...t, folder, project: join(t.home, '.claude', 'projects', folder) };
}

/** Reads every turn, keeping the log lines. */
async function read(h: string) {
  const logs: string[] = [];
  const r = await readTurns({ ...ctxFor(h, [], NOW, EVERY_TURN), log: (m) => logs.push(m) });
  return { ...r, logs };
}

const turnsOf = (item: RawItem | undefined) => item?.body?.split(TURN_SEP);

test('every typed turn is read, and nothing else is', async () => {
  const h = home();
  try {
    session(h.project, 'a1.jsonl', [
      user('Plan the kiln firing schedule for Friday'),
      line({
        type: 'assistant',
        message: { role: 'assistant', content: [{ type: 'text', text: 'canary-reply' }] }
      }),
      user(
        [
          { type: 'tool_result', tool_use_id: 't1', content: 'canary-tool' },
          { type: 'text', text: 'Tool said canary-tool output here' }
        ],
        {
          toolUseResult: { stdout: 'canary-tool' }
        }
      ),
      line({ type: 'attachment', attachment: { type: 'file', content: 'canary-attachment' } }),
      user([
        { type: 'text', text: 'Now price the new mugs <command-args>canary-args</command-args>' },
        { type: 'image', source: { type: 'base64', data: 'canary-image' } }
      ]),
      user('Caveat canary-meta wrapper text here', { isMeta: true }),
      user('A subagent canary-sidechain prompt here', { isSidechain: true }),
      user('This session canary-compact was summarised here', { isCompactSummary: true }),
      user([{ type: 'text', text: 'Draft the studio newsletter for March' }])
    ]);
    const { items } = await read(h.home);
    assert.equal(items.length, 1);
    assert.deepEqual(turnsOf(items[0]), [
      'Plan the kiln firing schedule for Friday',
      'Now price the new mugs',
      'Draft the studio newsletter for March'
    ]);
    assert.equal(items[0].key, 'claude:a1');
    assert.equal(items[0].kind, 'prompt');
    const seen = JSON.stringify(items);
    for (const c of [
      'reply',
      'tool',
      'attachment',
      'args',
      'image',
      'meta',
      'sidechain',
      'compact'
    ])
      assert.ok(!seen.includes(`canary-${c}`), `canary-${c} is never read`);
  } finally {
    h.cleanup();
  }
});

test('a session is read to its end, past the first prompt limits', async () => {
  const h = home();
  try {
    const replies = Array.from({ length: 450 }, (_, i) =>
      line({ type: 'assistant', message: { content: [{ type: 'text', text: `reply ${i}` }] } })
    );
    session(h.project, 'long.jsonl', [
      user('Plan the kiln firing schedule for Friday'),
      ...replies,
      user('Order more clay for the studio')
    ]);
    const { items } = await read(h.home);
    assert.deepEqual(turnsOf(items[0]), [
      'Plan the kiln firing schedule for Friday',
      'Order more clay for the studio'
    ]);
  } finally {
    h.cleanup();
  }
});

test('a long turn and a secret are not kept as text, and are counted; a short reply is kept', async () => {
  const h = home();
  try {
    const paste = 'clay '.repeat(400) + 'x';
    assert.equal(paste.length, TURN_MAX_CHARS + 1);
    session(h.project, 'b1.jsonl', [
      user('Plan the kiln firing schedule for Friday'),
      user(paste),
      user('my token is ghp' + '_abcdefghijklmnopqrstuvwxyz0123'),
      user('yes go')
    ]);
    const { items, logs } = await read(h.home);
    assert.deepEqual(turnsOf(items[0]), ['Plan the kiln firing schedule for Friday', 'yes go']);
    assert.equal(items[0].facts?.turns, 4);
    assert.ok(!JSON.stringify(items).includes('ghp_'));
    assert.ok(
      logs.includes(
        'turns: 2 kept of 4 typed in 1 sessions; 1 long, 1 possible secrets, 0 pull requests'
      ),
      logs.join('\n')
    );
  } finally {
    h.cleanup();
  }
});

test('a program’s session and a steered desktop session are never read', async () => {
  const h = home();
  try {
    session(h.project, 'sdk.jsonl', [
      line({ type: 'user', entrypoint: 'sdk-cli', message: { content: 'canary-sdk review it' } })
    ]);
    const steered = '0b5f1c2e-1111-4a6e-9c1d-000000000002';
    session(h.project, `${steered}.jsonl`, [
      user('Review canary-steered pull request now', { entrypoint: 'claude-desktop' })
    ]);
    const records = join(
      h.home,
      'Library',
      'Application Support',
      'Claude',
      'claude-code-sessions',
      'f1',
      's1'
    );
    mkdirSync(records, { recursive: true });
    writeFileSync(
      join(records, `local_${steered}.json`),
      JSON.stringify({ cliSessionId: steered, steeredByRemoteClient: true })
    );
    // A program that takes over a typed session later: the whole session is left out.
    session(h.project, 'taken.jsonl', [
      user('Plan the kiln canary-taken firing schedule'),
      line({ type: 'user', entrypoint: 'sdk-cli', message: { content: 'automated follow up' } })
    ]);
    const { items } = await read(h.home);
    assert.deepEqual(items, []);
  } finally {
    h.cleanup();
  }
});

test('a project keeps its typed turns and distinct pull requests, only with every turn on', async () => {
  const h = home();
  try {
    session(h.project, 'c1.jsonl', [
      user('Plan the kiln firing schedule for Friday'),
      prLink('ana/tidewick', 12),
      prLink('ana/tidewick', 12),
      prLink('ana/tidewick', 14),
      user('yes go')
    ]);
    session(
      join(h.home, '.claude', 'projects', `${h.folder}--claude-worktrees-glaze`),
      'c2.jsonl',
      [user('Price the new mugs for the market')]
    );
    // Outside the 30 days: its turns are read, but not counted for the project.
    session(
      h.project,
      'old.jsonl',
      [user('Sketch the old studio sign again'), prLink('ana/tidewick', 9)],
      new Date(NOW.getTime() - 40 * DAY)
    );

    const items = await agentsScanner.run(ctxFor(h.home, [], NOW, EVERY_TURN));
    const project = items.find((i) => i.kind === 'agent-project' && i.key === h.folder);
    assert.equal(project?.facts?.turns30d, 3);
    assert.equal(project?.facts?.prs30d, 2);
    assert.match(String(project?.text), /, 3 messages you typed\.$/);
    const c1 = items.find((i) => i.key === 'claude:c1');
    assert.equal(c1?.facts?.prs, 2);
    assert.equal(c1?.facts?.turns, 2);

    const first = await agentsScanner.run(ctxFor(h.home, [], NOW, { aiPrompts: true }));
    const without = first.find((i) => i.kind === 'agent-project' && i.key === h.folder);
    assert.equal(without?.facts?.turns30d, undefined);
    assert.equal(without?.facts?.prs30d, undefined);
    assert.doesNotMatch(String(without?.text), /messages you typed/);
    assert.equal(
      first.find((i) => i.key === 'claude:c1')?.body,
      'Plan the kiln firing schedule for Friday'
    );
  } finally {
    h.cleanup();
  }
});

test('a Codex session’s typed turns come from its user messages only', async () => {
  const h = home();
  try {
    session(join(h.home, '.codex', 'sessions', '2026', '11', '17'), 'rollout-1.jsonl', [
      line({ type: 'session_meta', payload: { cwd: '/Users/ana/code/lanterns' } }),
      line({
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'user',
          content: [{ type: 'input_text', text: 'canary-context injected by codex here' }]
        }
      }),
      line({
        type: 'event_msg',
        payload: { type: 'user_message', message: 'Write a haiku about paper lanterns' }
      }),
      line({
        type: 'event_msg',
        payload: { type: 'user_message', message: 'Make the second line much softer' }
      })
    ]);
    const { items } = await read(h.home);
    assert.equal(items.length, 1);
    assert.equal(items[0].key, 'codex:rollout-1');
    assert.equal(items[0].facts?.project, 'lanterns');
    assert.deepEqual(turnsOf(items[0]), [
      'Write a haiku about paper lanterns',
      'Make the second line much softer'
    ]);
    assert.ok(!JSON.stringify(items).includes('canary-context'));
  } finally {
    h.cleanup();
  }
});

test('a Codex session a program started is never read, first prompt or turns', async () => {
  const h = home();
  try {
    const dir = join(h.home, '.codex', 'sessions', '2026', '11', '17');
    const typed = (name: string, meta: Record<string, unknown>, said: string) =>
      session(dir, name, [
        line({ type: 'session_meta', payload: { cwd: '/Users/ana/code/lanterns', ...meta } }),
        line({ type: 'event_msg', payload: { type: 'user_message', message: said } })
      ]);
    typed('rollout-exec.jsonl', { originator: 'codex_exec', source: 'exec' }, 'canary-exec review');
    typed('rollout-source.jsonl', { source: 'exec' }, 'canary-source review');
    typed(
      'rollout-tui.jsonl',
      { originator: 'codex-tui', source: 'cli' },
      'Plan the lantern festival'
    );
    const { items } = await read(h.home);
    assert.deepEqual(
      items.map((i) => i.key),
      ['codex:rollout-tui']
    );
    assert.ok(!JSON.stringify(items).includes('canary-'));
    assert.deepEqual(await firstCodexPrompt(join(dir, 'rollout-exec.jsonl')), {
      ok: false,
      why: 'automated'
    });
    assert.equal((await firstCodexPrompt(join(dir, 'rollout-tui.jsonl'))).ok, true);
  } finally {
    h.cleanup();
  }
});

test('the scan says it read what you typed only when every turn was read', async () => {
  const h = home();
  try {
    session(h.project, 'd1.jsonl', [
      user('Plan the kiln firing schedule for Friday'),
      user('Order more clay for the studio')
    ]);
    const summary = async (deep: Record<string, boolean>) =>
      agentsScanner.summarize?.(await agentsScanner.run(ctxFor(h.home, [], NOW, deep)));
    assert.equal(
      await summary(EVERY_TURN),
      'Counted 1 agent sessions and read what you typed in 1 of them'
    );
    assert.equal(
      await summary({ aiPrompts: true }),
      'Counted 1 agent sessions and read 1 first prompts'
    );
  } finally {
    h.cleanup();
  }
});
