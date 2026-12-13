// A streamed text answer is the turn's words, never only its last message, by property over
// generated turns: for any order of text, reads, changes, keeps and offers, from Claude or Codex,
// every text the AI wrote is kept. A chat's shaped answer shows its answer field as it streams,
// however the JSON is cut (docs/decisions/2026-12-09_a-chat-answer-is-a-declared-shape.md). Every
// word here is invented.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import type { AgentChoice } from '@uuli/contract';
import { useThrowawayHome } from './home.ts';
import { forAll, rng, seedOf, type Rng } from './property/gen.ts';

const root = useThrowawayHome('turn-text-property', { closeMemory: true });
await (
  await (await import('@uuli/memory')).memory()
).setSetting('access', { sources: {}, folders: [], aiReadsText: true });

const { callAi } = await import('../src/lib/server/ai/call.ts');
const { useCliRunner } = await import('../src/lib/server/ai/run.ts');
const { answerSoFar, hasBody, turnSteps, turnText } =
  await import('../src/lib/server/ai/turn-text.ts');
const { LIVE_TOOLS } = await import('../src/lib/server/ai/purposes.ts');
const { AnswerProgress, shownDraft } = await import('../src/lib/server/chat-progress.ts');
const { fakeCli, sealedAsk } = await import('./fake-cli.ts');

const OWN = 'mcp__uuli-local__';
/** Tools that give the AI something to read: what it wrote before the last one is working talk. */
const READS = [
  `${OWN}read_calendar`,
  `${OWN}search_memory`,
  `${OWN}list_items`,
  `${OWN}read_file`,
  'mcp__claude_ai_Gmail__search_threads'
];
/** Tools that keep, change or offer: never the end of the answer. */
const NOT_READS = [
  `${OWN}note`,
  `${OWN}scam_steps`,
  `${OWN}change_item`,
  `${OWN}add_item`,
  `${OWN}make_rule`,
  `${OWN}move_event`,
  `${OWN}write_file`,
  `${OWN}install_tool`
];

const BODIES = [
  'Your dentist is at 9:30 on Friday [2].',
  'Rafi moves his half of the workshop out in January.',
  'Tomorrow: the van at Bridge Garage at 8, then the stall until 4.',
  "I'll check your calendar first.",
  'Done, that one is off your list now.',
  '**Saturday**\n- 10:00 climbing with Dev\n- 19:30 dinner [1]'
];
/** Text with no words: a chat no longer writes control lines, so blank text stands in for one. */
const CONTROLS = ['', ' ', '\n', '  \n '];

type Part = { text: string } | { tool: string };

/** A turn: text blocks (a body or blank text) and tool calls, in any order. */
function aTurn(r: Rng): Part[] {
  const parts: Part[] = [];
  const n = r.int(1, 7);
  for (let i = 0; i < n; i++) {
    if (r.chance(0.45)) {
      const body = r.chance(0.7) ? `${r.pick(BODIES)} (part ${i})` : '';
      parts.push({ text: body || r.pick(CONTROLS) });
    } else parts.push({ tool: r.chance(0.5) ? r.pick(READS) : r.pick(NOT_READS) });
  }
  return parts;
}

/**
 * Claude's `stream-json` for a turn: each message is its text blocks, then its tool calls, whose
 * results come back before the next message. `deltas` adds `--include-partial-messages` pieces.
 */
function claudeEvents(parts: Part[], deltas: boolean, seed: number): Record<string, unknown>[] {
  const r = rng(seed);
  const ev = (event: Record<string, unknown>) => ({ type: 'stream_event', event });
  const out: Record<string, unknown>[] = [{ type: 'system', subtype: 'init' }];
  let index = 0;
  let pending: string[] = [];
  let id = 0;
  const open = () => {
    if (deltas) out.push(ev({ type: 'message_start', message: {} }));
    index = 0;
  };
  const results = () => {
    if (!pending.length) return;
    out.push({
      type: 'user',
      message: {
        content: pending.map((t) => ({
          type: 'tool_result',
          tool_use_id: t,
          content: [{ type: 'text', text: '[9] a line' }]
        }))
      }
    });
    pending = [];
    open();
  };
  open();
  for (const p of parts) {
    if ('text' in p) {
      results();
      if (deltas) {
        out.push(ev({ type: 'content_block_start', index, content_block: { type: 'text' } }));
        for (let i = 0; i < p.text.length;) {
          const step = r.int(1, 9);
          out.push(
            ev({
              type: 'content_block_delta',
              index,
              delta: { type: 'text_delta', text: p.text.slice(i, i + step) }
            })
          );
          i += step;
        }
        out.push(ev({ type: 'content_block_stop', index }));
      }
      out.push({ type: 'assistant', message: { content: [{ type: 'text', text: p.text }] } });
    } else {
      const toolId = `toolu_${id++}`;
      if (deltas)
        out.push(
          ev({
            type: 'content_block_start',
            index,
            content_block: { type: 'tool_use', id: toolId, name: p.tool, input: {} }
          }),
          ev({ type: 'content_block_stop', index })
        );
      out.push({
        type: 'assistant',
        message: { content: [{ type: 'tool_use', id: toolId, name: p.tool, input: {} }] }
      });
      pending.push(toolId);
    }
    index++;
  }
  results();
  return out;
}

/** Codex's `exec --json` for a turn: each message and each tool call is one item. */
function codexEvents(parts: Part[]): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [{ type: 'thread.started', thread_id: 't' }];
  parts.forEach((p, i) => {
    if ('text' in p)
      out.push({
        type: 'item.completed',
        item: { id: `item_${i}`, type: 'agent_message', text: p.text }
      });
    else {
      const [, server, tool] = /^mcp__(.+?)__(.+)$/.exec(p.tool)!;
      out.push({
        type: 'item.completed',
        item: { id: `item_${i}`, type: 'mcp_tool_call', server, tool, status: 'completed' }
      });
    }
  });
  out.push({ type: 'turn.completed', usage: {} });
  return out;
}

const texts = (parts: Part[]) => parts.flatMap((p) => ('text' in p ? [p.text] : []));

let logins = 0;
function login(cli: AgentChoice['cli']): AgentChoice {
  const dir = join(root, `login-${++logins}`);
  mkdirSync(dir, { recursive: true });
  return { cli, profileDir: dir };
}

/** The turn asked through `callAi`, as a chat asks: its answer, and what its stream showed. */
async function asked(
  cli: AgentChoice['cli'],
  events: Record<string, unknown>[],
  last: string
): Promise<{ answer: string; shown: string }> {
  useCliRunner(
    fakeCli(() => ({ stream: events, ...(cli === 'codex' ? { text: last } : {}) })).runner
  );
  const progress = new AnswerProgress('What is on tomorrow?', []);
  try {
    const r = await callAi({
      ...(await sealedAsk('chat', 'You answer.', 'What is on tomorrow?')),
      agent: login(cli),
      ms: 5000,
      onLine: (e) => progress.line(e)
    });
    assert.ok(r.ok, 'the call answered');
    progress.answered(true);
    return { answer: r.value, shown: progress.view().draft };
  } finally {
    progress.finish();
    useCliRunner(null);
  }
}

test('every tool the property uses is of the kind the app says', () => {
  for (const t of [...READS, ...NOT_READS].filter((t) => t.startsWith(OWN))) {
    const kind = LIVE_TOOLS[t.slice(OWN.length) as keyof typeof LIVE_TOOLS].does;
    assert.equal(kind === 'read', READS.includes(t), t);
  }
});

test('for any turn, a body written anywhere is in the answer, and the stream shows what is kept', async () => {
  await forAll(seedOf('turn-text'), 120, aTurn, async (parts, i) => {
    const all = texts(parts);
    const bodies = all.filter(hasBody);
    for (const cli of ['claude', 'codex'] as const) {
      const events = cli === 'claude' ? claudeEvents(parts, true, i) : codexEvents(parts);
      const { answer, shown } = await asked(cli, events, all.at(-1) ?? '');
      if (bodies.length) {
        if (!hasBody(answer)) return `${cli}: a body was written, the answer has none`;
        if (!answer.includes(bodies.at(-1)!)) return `${cli}: the last body is not in the answer`;
      }
      // Eval 17, gap 3.1: nothing the AI wrote is lost, wherever its reads fall.
      for (const t of all) if (hasBody(t) && !answer.includes(t)) return `${cli}: a body is lost`;
      if (shown !== shownDraft(answer)) return `${cli}: the stream showed other words than kept`;
    }
    return true;
  });
});

test('Claude reads the same turn from its pieces and from its whole messages', async () => {
  await forAll(seedOf('turn-text-forms'), 200, aTurn, (parts, i) => {
    const pieces = turnText(turnSteps(claudeEvents(parts, true, i)));
    const whole = turnText(turnSteps(claudeEvents(parts, false, i)));
    const codex = turnText(turnSteps(codexEvents(parts)));
    return pieces === whole && whole === codex ? true : `${pieces} | ${whole} | ${codex}`;
  });
});

test('an answer written before the scam steps, a note or a change is kept whole', async () => {
  for (const tool of ['scam_steps', 'note', 'change_item', 'make_rule']) {
    const parts: Part[] = [
      { tool: `${OWN}search_memory` },
      { text: 'Call your bank on the number on your card first.' },
      { tool: `${OWN}${tool}` },
      { text: 'The steps are under this answer.' }
    ];
    const { answer, shown } = await asked('claude', claudeEvents(parts, true, 3), '');
    assert.match(answer, /^Call your bank on the number on your card first\./, tool);
    assert.equal(
      shown,
      'Call your bank on the number on your card first.\n\nThe steps are under this answer.',
      tool
    );
  }
});

test('an answer written before a last read is kept (eval 17: "I have put Tuesday together above")', () => {
  const parts: Part[] = [
    { tool: `${OWN}read_calendar` },
    { text: 'Tuesday: 8 to 10 Kestrel, 12 lunch with Aminata, 5 call with Greg.' },
    { tool: `${OWN}list_items` },
    { tool: `${OWN}sources` },
    { text: 'The one thing to settle is the clash at 6.' }
  ];
  assert.equal(
    turnText(turnSteps(claudeEvents(parts, true, 5))),
    'Tuesday: 8 to 10 Kestrel, 12 lunch with Aminata, 5 call with Greg.\n\nThe one thing to settle is the clash at 6.'
  );
});

describe('a shaped answer shows its answer field as it streams', () => {
  const whole = JSON.stringify({ answer: 'Line one\n"quoted" \\ done é', sources: [3, 1] });
  test('every cut of the JSON shows a start of the answer, never more', () => {
    const full = 'Line one\n"quoted" \\ done é';
    for (let i = 0; i <= whole.length; i++) {
      const shown = answerSoFar(whole.slice(0, i));
      assert.ok(full.startsWith(shown), `cut at ${i} shows ${JSON.stringify(shown)}`);
    }
    assert.equal(answerSoFar(whole), full);
  });
  test('nothing shows before the field begins, or when sources come first', () => {
    assert.equal(answerSoFar('{"sour'), '');
    assert.equal(answerSoFar('{"sources":[2],"answer":"Hi'), 'Hi');
  });
  test('an escaped character code reads as its character', () => {
    assert.equal(answerSoFar('{"answer":"caf\\u00e9 at 9'), 'café at 9');
    assert.equal(answerSoFar('{"answer":"caf\\u00'), 'caf');
  });
});
