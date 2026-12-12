// Writes invented, labelled chat lines, 80 per call, one language per call.
// node write.ts <from> <to> [parallel]   One file per batch in work/written/; a rerun skips what is done.
// Batches 0 to 11 are English, then 4 for each other language. Every person, place and line is made up.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { claude } from '../reactions/write.ts';
import { KIND_NAMES, LANGUAGES, RULES, type Language } from './library.ts';

export const SITUATIONS = [
  'a family group chat and a partner: chores, school runs, groceries, a parent visiting',
  'friends making plans: dinners, a birthday, a trip, a game night, borrowed things',
  'a work team chat: reviews, a launch, a report, meetings, a shared doc',
  'clients and customers of a freelancer or a small shop: quotes, orders, invoices, deliveries',
  'parents of a school class and a sports club: kit, lifts, a bake sale, match days',
  'services and appointments: a dentist, a garage, a landlord, a plumber, a pharmacy, a courier',
  'neighbours and a community group: a hedge, parcels, a street party, a lost cat',
  'a wedding or a move being organised: venues, vans, RSVPs, deposits'
];

export const STYLES = [
  'casual texting: lowercase, slang, the odd typo, some emoji',
  'full, polite sentences',
  'heavy slang and abbreviations, typos left in',
  'dictated by voice: run-on, filler words, little punctuation',
  'in a hurry, several things in one line',
  'a little formal, as in an email'
];

/** English batches lean on its varieties, so the reader is not tuned to one. */
const ENGLISHES = [
  'American English',
  'British English',
  'Australian English',
  'Indian English',
  'Hinglish (English mixed with romanised Hindi words)',
  'Irish and Scottish English'
];

export const ORDER: Language[] = ['en', 'es', 'fr', 'de', 'pt', 'it', 'ja', 'zh'];
const EN_BATCHES = 12;
const OTHER_BATCHES = 4;
/** The language of batch n: 12 English, then 4 of each other. */
export function languageOf(n: number): Language {
  if (n < EN_BATCHES) return 'en';
  return ORDER[1 + Math.floor((n - EN_BATCHES) / OTHER_BATCHES)] ?? 'en';
}
export const BATCHES = EN_BATCHES + OTHER_BATCHES * (ORDER.length - 1);

export const SCHEMA = {
  type: 'object',
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          from: { type: 'string', enum: ['me', 'them'] },
          text: { type: 'string' },
          kinds: { type: 'array', items: { type: 'string', enum: KIND_NAMES } }
        },
        required: ['from', 'text', 'kinds']
      }
    }
  },
  required: ['items']
};

const dir = new URL('./work/written/', import.meta.url).pathname;

const prompt = (lang: Language, situation: string, style: string, variety: string) =>
  `Write 80 different chat lines in ${lang === 'en' ? variety : LANGUAGES[lang]}. Situation: ${situation}.
Style: ${style}.
About 55 are from "them" (someone writing to the person) and 25 from "me" (the person writing).
Spread them about like this: 22 asks, 12 promises (most from me, a few from them), 9 moved, 6 called off, and 31 none. Most of the none lines should be hard: they look like a kind and are not. Use every kind of hard none in the rules, and vary them. A few lines hold two kinds.
Vary length (two words to three sentences), people, days and times. Every name, place and detail is invented. Then label each line by the rules.`;

/**
 * Round 2, batches 40 to 47, one per language: asks with no question mark (orders, notices,
 * "don't forget", "let me know", asks said indirectly) beside the none lines that look most like
 * them, which round 1 had too few of.
 */
const round2 = (lang: Language, situation: string, style: string, variety: string) =>
  `Write 70 different chat lines in ${lang === 'en' ? variety : LANGUAGES[lang]}. Situation: ${situation}.
Style: ${style}.
About 50 are from "them" and 20 from "me".
30 are asks, most with no question mark: orders ("bring the chairs Saturday"), notices that something waits for the reader (a parcel to collect, a bill due, a form to sign), "don't forget", "let me know", asks said indirectly ("it would help if you could...", "you'll need to..."), asks with slang and typos. 10 are promises said in the plainest everyday ways, often with no "I will". 30 are none that look most like an ask or a promise: rhetorical and joking questions, questions about the past, asks someone else made, quoted asks, maybes, plans with no change, statements about what someone else will do.
Every name, place and detail is invented. Then label each line by the rules.`;

async function batch(n: number): Promise<void> {
  const file = `${dir}gen-${String(n).padStart(3, '0')}.json`;
  if (existsSync(file)) return;
  const lang = n >= BATCHES ? ORDER[(n - BATCHES) % ORDER.length] : languageOf(n);
  const situation = SITUATIONS[n % SITUATIONS.length];
  const style = STYLES[n % STYLES.length];
  const variety = ENGLISHES[n % ENGLISHES.length];
  const t0 = Date.now();
  const write = n >= BATCHES ? round2 : prompt;
  const r = (await claude(write(lang, situation, style, variety), RULES, SCHEMA)) as {
    items: unknown[];
  };
  writeFileSync(
    file,
    JSON.stringify({
      n,
      lang,
      situation,
      style,
      variety: lang === 'en' ? variety : null,
      items: r.items
    })
  );
  console.log(
    `batch ${n} (${lang}, ${situation.slice(0, 30)}): ${r.items.length} lines in ${((Date.now() - t0) / 1000).toFixed(0)} s`
  );
}

if (import.meta.url === `file://${process.argv[1]}`) {
  mkdirSync(dir, { recursive: true });
  const [from, to, par] = [
    Number(process.argv[2] ?? 0),
    Number(process.argv[3] ?? 1),
    Number(process.argv[4] ?? 1)
  ];
  const queue = Array.from({ length: to - from }, (_, i) => from + i);
  await Promise.all(
    Array.from({ length: par }, async () => {
      for (let n = queue.shift(); n !== undefined; n = queue.shift())
        await batch(n).catch((e) => console.log(`batch ${n} failed: ${String(e).slice(0, 300)}`));
    })
  );
}
