// Writes invented, labelled messages with Claude, one area of life per call, 100 per call.
// node write.ts <from> <to> [parallel]   Batches are saved one file each, so a rerun skips what is done.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { LIBRARY, NONE, RULES } from './library.ts';

const AREAS = [
  'wins at work: promotions, raises, praise, closing deals',
  'setbacks at work: rejections, lost clients, bad reviews, layoffs, reorgs',
  'job hunting: applications, interviews, offers, rejections, waiting to hear back',
  'startups and fundraising: investors, runway, launches, churn, pivots',
  'sales and customers: quotas, renewals, complaints, big accounts',
  'software and engineering: shipping, outages, bugs, code review, on-call',
  'meetings and office life: calendars, coworkers, back-to-back days, small office moments',
  'money: bills, savings goals, debt, unexpected expenses, taxes, windfalls',
  'housing: moving, buying, renting, landlords, repairs, neighbours',
  "the person's own health: checkups, diagnoses, recoveries, surgery, injuries, fitness milestones",
  "a family member's health: parents ageing, hospital stays, good and bad test results",
  'mental health and stress: anxiety, burnout, overwhelm, therapy, good days and bad days',
  'grief and loss: deaths of people and pets, anniversaries of a loss, funerals, said in plain and euphemistic ways',
  'pets: new pets, funny pets, sick pets, pets passing away, vet visits',
  'babies and toddlers: firsts, sleepless nights, daycare, pregnancy news good and hard',
  'kids at school: grades, bullying, sports, school plays, parent-teacher meetings',
  'teenagers: driving, college applications, arguments, proud moments',
  'exams and studying: upcoming exams, results, degrees, certifications',
  'dating and relationships: first dates, breakups, engagements, anniversaries, fights',
  'marriage and partners: sweet moments, hard conversations, separations, date nights',
  'friendships: reconnecting, falling out, friends moving away, friends visiting',
  'family events: weddings, birthdays, holidays, reunions, family drama',
  'travel: trips, delays, lost luggage, amazing views, cancelled flights',
  'commuting and errands: traffic, trains, groceries, small daily wins and annoyances',
  'hobbies: music, gardening, cooking, painting, gaming, reading',
  'sports and fitness: races, personal bests, injuries, team results',
  'creative work: writing a book, a podcast, a YouTube channel, a portfolio',
  'side projects: launches, first users, abandoned ideas, small wins',
  'gossip and plot twists: coworker drama, friend group news, surprising updates, nothing cruel',
  'admin and legal: visas, paperwork, court, insurance claims, fines',
  'cars and transport: breakdowns, new car, accidents, tickets',
  'tech trouble: laptops dying, lost files, phones, wifi, printers',
  'small awkward mishaps: typos to the boss, wrong person texted, spills, muted on calls',
  'birthdays: their own, kids, parents, friends, forgotten birthdays',
  'community and volunteering: charity runs, neighbours, local events',
  'questions to Uuli about their own data: calendar, list, messages, app time, what is due',
  'requests to Uuli to write things: emails, replies, posts, speeches, toasts, notes, some happy and some hard (condolences, apologies, layoffs)',
  'advice and planning questions to Uuli: decisions, ideas, how to handle a situation, what to do next',
  'thanks and feedback to Uuli: thanks, praise, mild complaints about a draft',
  'banter and jokes with Uuli: playful lines, teasing, puns',
  'greetings and check-ins: good morning, heading out, back online, signing off, late at night',
  'sarcasm about everyday setbacks, across every area of life',
  'news said with negation: did not, never, no longer, failed to, across every area of life',
  'mixed news: good and bad in the same message',
  'waiting and hoping: results pending, decisions pending, fingers crossed moments',
  'about to do something hard: pitches, exams, hard conversations, races, first days, surgery tomorrow',
  'impressive numbers and streaks: records, milestones, big metrics, personal bests',
  'genuinely surprising but not bad news',
  'long rambling messages that mix a request with a feeling',
  'very short messages: one to four words, slang, emoji, lowercase'
];

const SCHEMA = {
  type: 'object',
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          text: { type: 'string' },
          reaction: { type: 'string', enum: [...Object.keys(LIBRARY), NONE] },
          also_ok: {
            type: 'array',
            items: { type: 'string', enum: [...Object.keys(LIBRARY), NONE] }
          },
          serious: { type: 'boolean' }
        },
        required: ['text', 'reaction', 'also_ok', 'serious']
      }
    }
  },
  required: ['items']
};

const STYLES = [
  'mostly casual texting: lowercase, contractions, the odd typo, some emoji',
  'mostly full sentences, a little formal',
  'a mix of very short and long messages',
  'some messages that mention people by first name and relationship ("my sister Ana")',
  'some messages written in a hurry, some reflective'
];

/** One call: 100 messages about one area, written and labelled. */
export function claude(prompt: string, system: string, schema: object): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const args = [
      '-p',
      '--output-format',
      'json',
      ...(process.env.UULI_TOOLS_MODEL ? ['--model', process.env.UULI_TOOLS_MODEL] : []),
      '--tools',
      '',
      '--strict-mcp-config',
      '--no-session-persistence',
      '--system-prompt',
      system,
      '--json-schema',
      JSON.stringify(schema)
    ];
    // The owner's own instructions and memory never load into a writing call (2026-11-26).
    const env = {
      ...process.env,
      CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1',
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1'
    };
    const child = spawn('claude', args, { stdio: ['pipe', 'pipe', 'pipe'], env });
    let out = '';
    let err = '';
    const timer = setTimeout(() => child.kill('SIGTERM'), 900_000);
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('close', (code) => {
      clearTimeout(timer);
      try {
        const r = JSON.parse(out);
        if (r.is_error || !r.structured_output)
          return reject(new Error(`code ${code}: ${(r.result ?? err).toString().slice(0, 300)}`));
        resolve(r.structured_output);
      } catch {
        reject(new Error(`code ${code}: ${err.slice(0, 300)} ${out.slice(0, 300)}`));
      }
    });
    child.stdin.end(prompt);
  });
}

const dir = new URL('./work/written/', import.meta.url).pathname;
mkdirSync(dir, { recursive: true });

async function batch(n: number): Promise<void> {
  const file = `${dir}gen-${String(n).padStart(3, '0')}.json`;
  if (existsSync(file)) return;
  const area = AREAS[n % AREAS.length];
  const style = STYLES[Math.floor(n / AREAS.length) % STYLES.length];
  const prompt = `Write 100 different messages a person might send to Uuli, their AI assistant, in a chat. Area of life: ${area}.
Style: ${style}.
Make them varied and realistic: different people, ages, jobs and situations; statements, questions and requests; good, bad and neutral news; some subtle, some hard to read. About 40 of the 100 should rightly get no reaction (requests, lookups, plain updates). Include tricky cases: sarcasm, negation, euphemism, mixed news, happy words inside a sad message and sad words inside a happy one, when they fit this area.
Every name, place and detail is invented. Then label each message by the rules.`;
  const t0 = Date.now();
  const r = (await claude(prompt, RULES, SCHEMA)) as { items: unknown[] };
  writeFileSync(file, JSON.stringify({ n, area, style, items: r.items }));
  console.log(
    `batch ${n} (${area.slice(0, 40)}): ${r.items.length} items in ${((Date.now() - t0) / 1000).toFixed(0)} s`
  );
}

if (import.meta.url === `file://${process.argv[1]}`) {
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
