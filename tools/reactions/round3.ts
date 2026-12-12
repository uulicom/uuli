// Round 3 (2026-11-26): the gaps round 2 left. Lines after good news that say what comes next, news
// said loudly (the model had learned that "!" means good news, so "!!!" turned a setback into a
// cheer), fresh awkward and bodily humour (round 2's was dropped), credit going to the wrong person,
// and near misses said again. Invented, labelled by Claude; check2.ts and merge2.ts with ROUND=3 do
// the rest.
// node round3.ts [parallel]   Writes work/threads3/ and work/singles3/; a rerun skips what is done.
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

/** 12 batches of 25 conversations each. */
const THREAD_KINDS = [
  'good news or a happy occasion (a launch, a win, an anniversary, a birthday, a new home, a pet coming home), then one to three more messages about it: the plans to celebrate, details, how they feel. Each later line is labelled for what it adds, read with the lines before it',
  'news said with feeling over several messages: exclamation marks, capitals, "ugh", "omg", stretched words ("noooo", "yesss"); a setback said loudly then how they cope, or a win said loudly then the plans'
];
/** 8 batches of 100 messages each. */
const SINGLE_KINDS = [
  'bad news and setbacks said loudly, across every area of life: exclamation marks, capitals, "ugh", "omg", "noooo". Job loss, breakups, illness, money trouble, break-ins, rejections, cancelled plans, and small daily annoyances. About half are serious',
  'good news said loudly and the same kinds of good news said flatly: with "!!!", with capitals, and with a plain full stop, across every area of life, from small wins to big ones',
  'awkward, embarrassing and bodily humour said lightly: tripping, spills, wrong names, autocorrect, burps and gas, a loud stomach in a quiet room, clothes mishaps, often asked as a question ("what do I do?")',
  'credit going to the wrong person: a coworker presenting their idea as their own, the boss thanking someone else for their work, a friend retelling their story as their own. Said angrily, wryly, sadly, and some shrugged off'
];
/** Added after the first round 3 build gave 🔥 to "We came in second, again": 8 batches of 100. */
const NEAR_MISS =
  'near misses and the same disappointment again: second place, runner-up, shortlisted then passed over, so close, "again", "every year", "third time"; said flatly, wryly or sadly, and some honestly proud of coming second';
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
  if (n < 24) {
    const file = `${dir('threads3')}thread-${String(n).padStart(3, '0')}.json`;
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
    const file = `${dir('singles3')}single-${String(n).padStart(3, '0')}.json`;
    if (existsSync(file)) return;
    const kind = n >= 56 ? NEAR_MISS : SINGLE_KINDS[n % SINGLE_KINDS.length];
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

// 24 thread batches (0 to 23), 32 single batches (24 to 55), then 8 of near misses (56 to 63).
const par = Number(process.argv[2] ?? 8);
const queue = Array.from({ length: 64 }, (_, i) => i);
await Promise.all(
  Array.from({ length: par }, async () => {
    for (let n = queue.shift(); n !== undefined; n = queue.shift())
      await job(n).catch((e) => console.log(`batch ${n} failed: ${String(e).slice(0, 200)}`));
  })
);
