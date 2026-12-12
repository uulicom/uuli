// Round 2 (2026-11-25): short conversations, so the model learns to read a message with the ones
// before it, and single messages for the gaps @joshxpierce's own threads showed. Invented, labelled by Claude.
// node threads.ts <from> <to> [parallel]   Writes work/threads/ and work/singles/.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { LIBRARY, NONE, RULES } from './library.ts';
import { claude } from './write.ts';

const R = [...Object.keys(LIBRARY), NONE];
const label = {
  type: 'object',
  properties: {
    text: { type: 'string' },
    reaction: { type: 'string', enum: R },
    also_ok: { type: 'array', items: { type: 'string', enum: R } },
    serious: { type: 'boolean' }
  },
  required: ['text', 'reaction', 'also_ok', 'serious']
};
const THREADS = {
  type: 'object',
  properties: {
    threads: {
      type: 'array',
      items: {
        type: 'object',
        properties: { lines: { type: 'array', items: label } },
        required: ['lines']
      }
    }
  },
  required: ['threads']
};
const SINGLES = {
  type: 'object',
  properties: { items: { type: 'array', items: label } },
  required: ['items']
};

const THREAD_KINDS = [
  'bad news, then a follow-up about it (remembering, details, how they feel), then maybe a question',
  'a funny or embarrassing story told over several messages, the joke carried on',
  'good news told in parts: a teaser ("guess what"), then the news, then more about it',
  'a topic change: sad or serious first, then "anyway" or "on a brighter note" and good news, or the other way',
  'a person chatting with Uuli about Uuli itself: features they are building or testing, what they like, playful questions to Uuli',
  'a worry that builds or eases over messages: waiting on results, then the result (good or bad)',
  'small talk that turns into a real request or a question needing thought',
  'mixed feelings over several messages: sad and hopeful, proud and nervous',
  'a hard day, venting over several messages, then a lighter line at the end',
  'plans and logistics over several messages, mostly needing no reaction, with one line that does',
  'family and pets over several messages: sweet moments, a sick pet, a new pet after a loss',
  'work over several messages: a win, a setback, a joke about a coworker, a question'
];
const SINGLE_KINDS = [
  'messages to Uuli about Uuli itself or about the person building or testing it: excitement, feedback, jokes, questions about what Uuli thinks or feels',
  'questions to Uuli about itself or big open questions that need thought: regrets, favourites, opinions, what-ifs',
  'awkward, embarrassing and bodily humour, often asked as a question ("what do I do?"): gas, spills, wrong names, falling over, said lightly',
  'remembering someone or a pet who died, lovingly: memories, how long they had them, what they were like',
  'mixed news that ends hopeful or loving: moving on, a new start after a loss, bittersweet milestones'
];
const STYLES = [
  'casual texting, lowercase, some emoji',
  'full sentences',
  'a mix of short and long'
];

const dir = (s: string) => {
  const d = new URL(`./work/${s}/`, import.meta.url).pathname;
  mkdirSync(d, { recursive: true });
  return d;
};

async function job(n: number): Promise<void> {
  const style = STYLES[n % STYLES.length];
  const t0 = Date.now();
  if (n < 120) {
    const file = `${dir('threads')}thread-${String(n).padStart(3, '0')}.json`;
    if (existsSync(file)) return;
    const kind = THREAD_KINDS[n % THREAD_KINDS.length];
    const r = (await claude(
      `Write 25 different short conversations a person has with Uuli, their AI assistant, in one chat. Each is 2 to 4 messages the person sends in a row (Uuli's answers are left out). Kind: ${kind}. Style: ${style}. Different people, ages and situations; every name and detail invented. Some messages in each conversation need no reaction. Then label every message by the rules, reading each with the messages before it in its conversation.`,
      RULES,
      THREADS
    )) as { threads: unknown[] };
    writeFileSync(file, JSON.stringify({ n, kind, style, threads: r.threads }));
    console.log(
      `thread batch ${n}: ${r.threads.length} conversations in ${((Date.now() - t0) / 1000).toFixed(0)} s`
    );
  } else {
    const file = `${dir('singles')}single-${String(n).padStart(3, '0')}.json`;
    if (existsSync(file)) return;
    const kind = SINGLE_KINDS[n % SINGLE_KINDS.length];
    const r = (await claude(
      `Write 100 different messages a person might send to Uuli, their AI assistant, in a chat. Kind: ${kind}. Style: ${style}. Different people and situations; every name and detail invented. Include some that rightly get no reaction. Then label each message by the rules.`,
      RULES,
      SINGLES
    )) as { items: unknown[] };
    writeFileSync(file, JSON.stringify({ n, kind, style, items: r.items }));
    console.log(
      `single batch ${n}: ${r.items.length} messages in ${((Date.now() - t0) / 1000).toFixed(0)} s`
    );
  }
}

const [from, to, par] = [
  Number(process.argv[2] ?? 0),
  Number(process.argv[3] ?? 150),
  Number(process.argv[4] ?? 8)
];
const queue = Array.from({ length: to - from }, (_, i) => from + i);
await Promise.all(
  Array.from({ length: par }, async () => {
    for (let n = queue.shift(); n !== undefined; n = queue.shift())
      await job(n).catch((e) => console.log(`batch ${n} failed: ${String(e).slice(0, 200)}`));
  })
);
