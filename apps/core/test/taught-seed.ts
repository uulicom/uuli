// The memory the taught route is read in, for its test and its timing script, so the state that is
// timed is the state that is asserted. Every chat, line and correction here is made up. Load it
// after the caller has set HOME and UULI_HOME: it loads memory.
import assert from 'node:assert/strict';
import type { AccessChoice } from '@uuli/contract';
import { memory } from '@uuli/memory';
import { useEmbedder } from '@uuli/models';
import { useCliRunner } from '../src/lib/server/ai/run.ts';
import { createChat, say } from '../src/lib/server/chats.ts';
import { correctAnswer } from '../src/lib/server/corrections.ts';
import { keepTelling, LEARNED_BY, setLearning } from '../src/lib/server/learned.ts';
import { toldHandle } from '../src/lib/server/truth/formed.ts';
import { standing } from '../src/lib/server/truth/now.ts';
import { fakeCli } from './fake-cli.ts';

/** What the stand-in AI says the user told it on a turn, as its schema answer holds it. */
export type Line = { statement: string; kind: string; quote: string };

/**
 * Lines as chats kept them before 9 Dec 2026, with no check of words (`keepTelling`): a chat no
 * longer learns lines, so this seeds the ones Uuli still holds. In place of the learning check deleted on 9 Dec 2026.
 */
export async function learnedSeed(
  lines: Line[],
  at: { chat: string; message: string; text?: string }
): Promise<{ id: string; statement: string; event: string }[]> {
  const kept: { id: string; statement: string; event: string }[] = [];
  for (const l of lines) {
    const k = await keepTelling(l, at);
    if (k) kept.push(k);
  }
  return kept;
}

/** An AI chosen, with its tools on or off. */
export const access = (agentTools: boolean): AccessChoice => ({
  aiReadsText: true,
  sources: {},
  folders: [],
  agent: { cli: 'claude' },
  agentTools
});

/**
 * The stand-ins for a caller with none of its own, the timing script: an embedder that gives each
 * text its own direction, so no line or correction is near another, and the stand-in AI app,
 * which answers the lines the setter it gives was handed last. A test file wires its own.
 */
export function useStandIns(): (lines: Line[]) => void {
  const DIM = 384;
  const axes = new Map<string, number>();
  useEmbedder(async (texts) =>
    texts.map((text) => {
      if (!axes.has(text)) axes.set(text, axes.size);
      if (axes.size > DIM) throw new Error(`more than ${DIM} texts: two would share a direction`);
      return Array.from({ length: DIM }, (_, j) => (j === axes.get(text) ? 1 : 0));
    })
  );
  let lines: Line[] = [];
  useCliRunner(
    fakeCli((run) =>
      run.args.includes('--json-schema')
        ? { value: { answer: 'Noted.', learned: lines } }
        : { text: 'Noted.' }
    ).runner
  );
  return (next) => (lines = next);
}

/** The chats `seedTaught` made, by id. */
export interface TaughtChats {
  /** Asked one question and taught nothing. */
  quiet: string;
  /** Five chats that taught the 20 learned lines between them. */
  taughtLines: string[];
  /** Five chats whose answers got the 20 "That's wrong"s between them. */
  corrected: string[];
}

/**
 * Chooses an AI with its tools off, turns learning on with nothing learned, then holds 20 learned
 * lines and 20 corrections, and asserts each is held, so a read of this memory is never a read of
 * nothing. `nextLines` sets the lines the caller's stand-in AI answers next: each caller wires its
 * own, so the seed is told how.
 */
export async function seedTaught(nextLines: (lines: Line[]) => void): Promise<TaughtChats> {
  const mem = await memory();
  await mem.setSetting('access', access(false));
  await setLearning({ on: true, removeAll: true });

  const taughtLines = await Promise.all([1, 2, 3, 4, 5].map(async () => (await createChat({})).id));
  // A chat no longer learns lines from its answer, so each line is kept as a chat once kept it.
  for (let i = 0; i < 20; i++) {
    const chat = taughtLines[i % 5];
    const text = `I collect ${i} stamps`;
    const said = await say(chat, text);
    assert.ok(said, `chat ${chat} is kept`);
    const line = await mem.db.query<{ id: string }>(
      `select id from chat_messages where chat_id = $1 and role = 'you' order by created_at desc limit 1`,
      [chat]
    );
    await learnedSeed(
      [{ statement: `You collect stamps from year ${i}`, kind: 'habit', quote: `I collect ${i}` }],
      { chat, message: line.rows[0].id, text }
    );
  }
  nextLines([]);
  const corrected = await Promise.all([1, 2, 3, 4, 5].map(async () => (await createChat({})).id));
  const sea = (i: number) => `In year ${i} I lived by the sea`;
  for (let i = 0; i < 20; i++) {
    const asked = await say(corrected[i % 5], `What did I do in year ${i}?`);
    assert.ok(asked, `chat ${corrected[i % 5]} is kept`);
    await correctAnswer(asked.reply.id, sea(i));
  }
  const quiet = (await createChat({})).id;
  await say(quiet, 'What is on today?');

  assert.equal((await standing({ sources: [LEARNED_BY] })).length, 20);
  // Each correction's words stand as the user's claim, under the id their words give.
  const own = new Set(
    (await standing({ sources: ['you'] })).flatMap((c) => (c.handle ? [c.handle] : []))
  );
  const said = await mem.events({ sources: ['you'], kinds: ['correction'] });
  for (let i = 0; i < 20; i++) {
    assert.ok(own.has(toldHandle(sea(i))), `the words of correction ${i} are held`);
    assert.ok(
      said.some((e) => e.body.words === sea(i)),
      `correction ${i} is in the log`
    );
  }
  return { quiet, taughtLines, corrected };
}
