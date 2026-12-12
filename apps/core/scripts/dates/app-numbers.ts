// What the app computes for an answer's numbers (sandbox only, nothing ships), on a persona built
// by tools/persona-env/build.ts, with no AI call. The days are typed, as the chat's AI gives them to
// the app_time and read_day tools; the numbers are the tools' own answers, read from the lines the
// AI would get. Run on the eval's pinned clock in any zone:
//
//   TZ=<zone> UULI_CLOCK=<instant> node --import src/lib/server/evals/clock-preload.ts \
//     scripts/dates/app-numbers.ts <built persona folder> <out.json>
//
// Every AI request goes to a stand-in that records it and refuses, and the run fails if any was
// made. Writes the zone, the pinned instant and each computed value as JSON.
import { writeFileSync } from 'node:fs';
// By name, not a dynamic import: the AI runner reads nothing when it loads, and a test allows only
// the AI call path to import its `runCli`.
import { useCliRunner } from '../../src/lib/server/ai/run.ts';
import { childHome } from '../child-home.ts';

const [out, file] = process.argv.slice(2);
if (!out || !file) {
  console.error('Usage: app-numbers.ts <built persona folder> <out.json>');
  process.exit(1);
}
const pinned = process.env.UULI_CLOCK;
if (!pinned) throw new Error('UULI_CLOCK is not set: run on the pinned clock');
// Before any import that reaches memory or the home readers, as eval.ts does.
childHome(out);

const aiCalls: string[] = [];
useCliRunner(async (run) => {
  aiCalls.push(`${run.cli} ${run.args.join(' ')}`);
  throw new Error('no AI call is allowed in the hand count');
});

const { memory } = await import('@uuli/memory');
const { preparePersona } = await import('../../src/lib/server/evals/persona.ts');
const { loadAppTime } = await import('../../src/lib/server/evals/cases.ts');
const { addDays, dayOf, weekdayOf } = await import('@uuli/contract');
const { periodBetween, EVERYTHING } = await import('../../src/lib/server/apptime/period.ts');
const { readAppTime, readDays } = await import('../../src/lib/server/live/read-day-tool.ts');
const { recall } = await import('../../src/lib/server/recall/index.ts');
const { ended, standing } = await import('../../src/lib/server/truth/now.ts');
const { openGate } = await import('../../src/lib/server/gate/index.ts');
const { RECALL_BUDGET } = await import('../../src/lib/server/recall/budget.ts');
const { withTheirWords } = await import('../../src/lib/server/watch/context.ts');
const { GET: dayRoute } = await import('../../src/routes/api/day/+server.ts');

const now = new Date(pinned);
const mem = await memory();
await mem.db.query('set enable_indexscan = off');
const prepared = await preparePersona(out, { agent: false });
const appTimeFrom = await loadAppTime(out);

// The days the chat's AI gives app_time, in the order compare.ts reads them: today, yesterday,
// the latest Monday (today on a Monday), last week, this week so far, and everything.
const today = dayOf(now);
const monday = addDays(today, -((weekdayOf(today) + 6) % 7));
const APP_ASKS = [
  { from: today },
  { from: addDays(today, -1) },
  { from: monday },
  { from: addDays(monday, -7), to: addDays(monday, -1) },
  { from: monday, to: today },
  { everything: true }
];
const appTime = [];
for (const asked of APP_ASKS) {
  const period = periodBetween(asked, now);
  if (typeof period === 'string')
    throw new Error(`app_time refused ${JSON.stringify(asked)}: ${period}`);
  const read = await readAppTime(asked, await openGate('chat'), now);
  appTime.push({
    asked,
    period: { from: period.from.toISOString(), to: period.to.toISOString(), label: period.label },
    everything: period.label === EVERYTHING,
    text: read.lines.map((l) => l.text).join('\n')
  });
}

const summary = (await mem.getSetting<string>('summary')) ?? '';
const reveal = await mem.latestReveal();
const repoNodes = await mem.db.query<{ label: string; facts: Record<string, unknown> }>(
  `select label, facts from nodes where type = 'item' and facts ? 'firstCommit'`
);
const commitEvidence = JSON.stringify(reveal ?? {}).match(/[^"]*commits[^"]*/g) ?? [];

// Questions whose recalled claims carry their spans ("since March"), read against the local month.
const SPAN_QUESTIONS = [
  'What was I into about four months ago?',
  'What was I working on about three months ago?'
];
// Uuli's claims that stand or ended, as recall dates them.
const lines = [...(await standing()), ...(await ended())].map((c) => ({
  id: c.id,
  by: c.source,
  status: c.status,
  statement: c.text,
  since: c.validFrom ?? c.saidAt,
  until: c.validTo ?? null
}));
const recalled = [];
for (const q of SPAN_QUESTIONS) {
  const r = await recall(
    { question: q, purpose: 'chat', budget: RECALL_BUDGET.chat },
    { gate: await openGate('chat'), now }
  );
  recalled.push({
    q,
    lines: r.evidence.map(withTheirWords).filter((t) => /since|stopped seeing/.test(t))
  });
}
const topicFacts = await mem.db.query<{ label: string; first: string | null; last: string | null }>(
  `select label, facts->>'first' as first, facts->>'last' as last from nodes where type = 'topic'`
);

const localDate = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const yesterday = new Date(now);
yesterday.setDate(yesterday.getDate() - 1);
const days = [];
for (const date of [localDate(now), localDate(yesterday)]) {
  const res = await dayRoute({
    url: new URL(`http://127.0.0.1/api/day?date=${date}`)
  } as Parameters<typeof dayRoute>[0]);
  const body = (await res.json()) as {
    date: string;
    moments: { at: string; kind: string; title: string; app: string; from_me: boolean }[];
    days: { day: string; n: number }[];
  };
  days.push({
    date,
    start: body.date,
    moments: body.moments.map((m) => ({
      at: new Date(m.at).toISOString(),
      kind: m.kind,
      title: m.title,
      app: m.app
    })),
    dayList: body.days
  });
}
const dayBlocks = [];
for (const from of [today, addDays(today, -1)]) {
  // read_day's lines, each with the words of others put back in its slots, as the eval reads a line.
  const read = await readDays({ from }, await openGate('chat'), now);
  dayBlocks.push({
    from,
    text: read.lines.map((l) => withTheirWords({ text: l.text, theirs: l.theirs ?? [] })).join('\n')
  });
}

if (aiCalls.length) {
  console.error(`app-numbers: ${aiCalls.length} AI calls were attempted`);
  process.exit(2);
}
writeFileSync(
  file,
  JSON.stringify(
    {
      zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      envTZ: process.env.TZ ?? null,
      pinned,
      now: now.toISOString(),
      clockAtEnd: new Date().toISOString(),
      personaNow: prepared.now.toISOString(),
      generatedBy: prepared.generatedBy,
      aiCalls: aiCalls.length,
      appTimeFrom: appTimeFrom?.toISOString() ?? null,
      appTime,
      summaryCommitLines: summary
        .split('\n')
        .filter((l) => /commit/i.test(l) || /^Commit (hours|weekdays)/.test(l)),
      repoNodes: repoNodes.rows,
      commitEvidence,
      lines,
      recalled,
      topicFacts: topicFacts.rows,
      days,
      dayBlocks
    },
    null,
    2
  )
);
console.log(
  `app: zone=${Intl.DateTimeFormat().resolvedOptions().timeZone} pinned=${pinned} personaNow=${prepared.now.toISOString()} aiCalls=${aiCalls.length} -> ${file}`
);
process.exit(0);
