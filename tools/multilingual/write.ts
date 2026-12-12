// Writes invented, labelled messages a person sends Uuli, 80 per call, in one language per call.
// node write.ts <from> <to> [parallel]   One file per batch in work/written/; a rerun skips what is done.
// Batches 0 to 29 are English, then 10 for each other language. Every person, place and line is made up.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { claude } from '../reactions/write.ts';
import { LANGUAGES, RULES, SHAPE_NAMES, WHEN_NAMES, type Language } from './library.ts';

export const AREAS = [
  'family and home: kids, a partner, parents, chores, school pickups, haircuts, birthdays',
  'work: meetings, clients, deadlines, pull requests, a launch, a team chat',
  'friends and social plans: dinners, trips, parties, a game night, a wedding',
  'a small business: orders, a market stall, invoices, customers, suppliers',
  'health and fitness routines: runs, a gym class, a doctor visit, sleep',
  'learning and hobbies: a language, an instrument, a 3D print, a garden',
  'money and admin: bills, taxes, insurance, a car, the bank',
  'travel and events: flights, a hotel, a town festival, concerts, a holiday',
  'writing and communication: replies owed, posts, emails, a toast, a thank-you',
  'the person themselves: their mood, their day, what they have been into, their habits'
];

export const STYLES = [
  'short and casual, lowercase, the odd typo',
  'full, polite sentences',
  'dictated by voice: run-on, filler words, little punctuation',
  'in a hurry, several things at once',
  'warm and chatty'
];

export const ORDER: Language[] = ['en', 'es', 'fr', 'de', 'pt', 'it', 'ja', 'zh'];
/** The language of batch n: 30 English, then 10 of each other. */
export function languageOf(n: number): Language {
  if (n < 30) return 'en';
  return ORDER[1 + Math.floor((n - 30) / 10)] ?? 'en';
}
export const BATCHES = 30 + 10 * (ORDER.length - 1);

export const SCHEMA = {
  type: 'object',
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          text: { type: 'string' },
          shape: { type: 'string', enum: SHAPE_NAMES },
          act: { type: 'boolean' },
          when: { type: 'string', enum: WHEN_NAMES },
          language: { type: 'string' }
        },
        required: ['text', 'shape', 'act', 'when', 'language']
      }
    }
  },
  required: ['items']
};

const dir = new URL('./work/written/', import.meta.url).pathname;

const prompt = (lang: Language, area: string, style: string) =>
  `Write 80 different messages a person sends to Uuli, their personal assistant, all in ${LANGUAGES[lang]}, written the way a native speaker would type them (not translated from English). Life area: ${area}. Style: ${style}.
Spread them across every shape, about 8 each, and across the times: about a quarter with no time, the rest spread over past, today, tonight, tomorrow, this weekend, next weekend, the rest of this week, next week, named weekdays, coming days and specific dates. About a quarter should have act true, in many wordings.
Include tricky cases: an agenda question that never says "agenda" or "plans" ("anything I'm forgetting Saturday?"), a do request phrased as a question ("can you put the dentist in for Tuesday?"), a check of email or calendar that is an answer with act true, a list that names a time gone by, a draft that names a day, talk that mentions a day ("so tired, tomorrow's huge"), a decision about a weekend, steps about something tonight.
Every name, place and detail is invented. Then label each message by the rules.`;

async function batch(n: number): Promise<void> {
  const file = `${dir}gen-${String(n).padStart(3, '0')}.json`;
  if (existsSync(file)) return;
  const lang = languageOf(n);
  const area = AREAS[n % AREAS.length];
  const style = STYLES[Math.floor(n / AREAS.length) % STYLES.length];
  const t0 = Date.now();
  const r = (await claude(prompt(lang, area, style), RULES, SCHEMA)) as { items: unknown[] };
  writeFileSync(file, JSON.stringify({ n, lang, area, style, items: r.items }));
  console.log(
    `batch ${n} (${lang}, ${area.slice(0, 30)}): ${r.items.length} in ${((Date.now() - t0) / 1000).toFixed(0)} s`
  );
}

if (import.meta.url === `file://${process.argv[1]}`) {
  mkdirSync(dir, { recursive: true });
  const [from, to, par] = [
    Number(process.argv[2] ?? 0),
    Number(process.argv[3] ?? BATCHES),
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
