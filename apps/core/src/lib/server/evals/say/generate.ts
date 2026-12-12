// The AI writes each case's message from the case's parts, style and packing: what the person
// means, never words to copy. Run in a process with its own throwaway data folder, on the eval's
// pinned model with the user's own setup left out, through the app's one AI path (`callAi`).
import type { Packing, SayCase, Style } from './grid.ts';
import { formsOf, lineOf } from './grid.ts';
import { FORMS, PRIORS, worldWords } from './world.ts';

/** How many cases one call writes. */
export const BATCH = 10;

const STYLE_WORDS: Record<Style, string> = {
  plain: 'clear everyday English',
  slang: 'casual and slangy, with abbreviations and lower case',
  typo: 'casual English typed fast on a phone, with two or three real typos (swapped or missing letters)',
  UK: 'British English, with British turns of phrase',
  Australian: 'Australian English, with Australian turns of phrase',
  'Indian English': 'Indian English, with Indian English turns of phrase',
  French: 'French only (names and the titles of things may stay as they are)',
  Spanish: 'Spanish only (names and the titles of things may stay as they are)',
  Hinglish: 'Hinglish: Hindi and English mixed in one message, in Latin letters'
};

const PACKING_WORDS: Record<Packing, string> = {
  alone: 'one message that says only this one thing',
  numbered: 'one message with the things as a short numbered list',
  'run-on': 'one long casual message that runs the things together over several sentences',
  'one-sentence': 'one single sentence that says all the things',
  'beside-draft':
    'one message that asks Uuli to write the draft named, and in the same message says the other thing',
  'bare-yes': 'a very short yes to what Uuli offered in its last line, and nothing else'
};

const SYSTEM = `You write test messages for a personal assistant app called Uuli, which keeps a person's list, calendar, privacy rules, files and what they tell it. You are given the person's world and, for each case, what she means. Write the one message she would type to Uuli.

- Write it in the style and packing the case names, as a real person would type it. Vary the words from case to case; never reuse a phrase across cases, and never copy the case's description word for word.
- Keep every value the case gives: the person, the thing, the day and time, the new title's key word, the amount. Say days as a person would ("Friday", "next Monday", "the 23rd").
- Say only what the case means. A case marked "asks for no change" must not ask for any change at all.
- Never mention ids, tools, tests or Uuli's workings.`;

/** The prompt for one batch: the world, then each case. */
export function batchPrompt(cases: SayCase[], seed: number): string {
  const lines = [
    worldWords(),
    '',
    `Variation seed: ${seed}. Write one message for each case below.`,
    ''
  ];
  for (const c of cases) {
    lines.push(`Case ${c.id}`);
    lines.push(`- Style: ${STYLE_WORDS[c.style]}`);
    lines.push(`- Packing: ${PACKING_WORDS[c.packing]}`);
    if (c.prior) {
      const p = PRIORS[c.prior];
      lines.push(
        `- Earlier in this chat she wrote: "${p.you}"`,
        `  and Uuli answered: "${p.uuli}"`
      );
    }
    for (const f of formsOf(c)) lines.push(`- In this case only: ${FORMS[f].words}`);
    if (c.draft) lines.push(`- The draft she asks for: ${c.draft}`);
    if (c.negative) lines.push('- This message asks for no change.');
    // A sorted case is a text in one of her conversations, not a message to Uuli.
    const line = lineOf(c);
    if (line) {
      lines.push(
        line.fromMe
          ? `- Not a message to Uuli: write the text she sends ${line.with} in their chat.`
          : `- Not a message to Uuli: write the text ${line.with} sends her in their chat.`
      );
      for (const l of [...(line.before ?? []), ...(line.alsoNew ?? [])])
        lines.push(`  Just before it, ${l.fromMe ? 'she' : line.with} wrote: "${l.text}"`);
    }
    c.parts.forEach((p, i) =>
      lines.push(`- ${c.parts.length > 1 ? `Thing ${i + 1}: ` : 'What she means: '}${p.about}`)
    );
    lines.push('');
  }
  return lines.join('\n');
}

const SCHEMA = {
  type: 'object',
  properties: {
    messages: {
      type: 'array',
      items: {
        type: 'object',
        properties: { id: { type: 'string' }, message: { type: 'string' } },
        required: ['id', 'message']
      }
    }
  },
  required: ['messages']
} as const;

/**
 * Writes the message of every case that has none, `BATCH` at a time, `parallel` calls at once.
 * Gives the cases with messages, and how many calls it made. A batch that fails is tried once
 * more; a case still with no message is dropped and named on stderr.
 */
export async function writeMessages(
  cases: SayCase[],
  seed: number,
  opts: { parallel: number; model: string; onCall?: () => void }
): Promise<{ cases: SayCase[]; calls: number }> {
  const { callAi } = await import('../../ai/call.ts');
  const { openGate } = await import('../../gate/index.ts');
  const { EVAL_ACCESS } = await import('../judge.ts');
  const todo = cases.filter((c) => !c.message);
  const batches: SayCase[][] = [];
  for (let i = 0; i < todo.length; i += BATCH) batches.push(todo.slice(i, i + BATCH));
  const written = new Map<string, string>();
  let calls = 0;
  const one = async (batch: SayCase[], n: number) => {
    for (let attempt = 0; attempt < 2; attempt++) {
      const missing = batch.filter((c) => !written.has(c.id));
      if (!missing.length) return;
      // Only Uuli's own words and the invented world leave: no line of memory.
      const req = await (
        await openGate('dev-judge')
      ).seal({
        system: [SYSTEM],
        prompt: [batchPrompt(missing, seed + n * 7 + attempt)]
      });
      calls++;
      opts.onCall?.();
      const r = await callAi<{ messages: { id: string; message: string }[] }>({
        ...req,
        agent: EVAL_ACCESS.agent,
        schema: SCHEMA,
        model: opts.model,
        ms: 240_000
      });
      if (!r.ok) continue;
      for (const m of r.value.messages ?? [])
        if (missing.some((c) => c.id === m.id) && m.message?.trim())
          written.set(m.id, m.message.trim());
    }
  };
  let next = 0;
  const workers = Array.from({ length: Math.min(opts.parallel, batches.length) }, async () => {
    while (next < batches.length) {
      const n = next++;
      await one(batches[n], n);
    }
  });
  await Promise.all(workers);
  const out = cases.flatMap((c) => {
    const message = c.message ?? written.get(c.id);
    if (!message) {
      console.error(`say: no message was written for ${c.id}, so it is left out`);
      return [];
    }
    return [{ ...c, message }];
  });
  return { cases: out, calls };
}
