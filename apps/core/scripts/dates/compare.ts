// Sets each hand-counted value (hand.ts) beside the value the app computed (app-numbers.ts) and
// writes the table (sandbox only, nothing ships). Imports nothing from the app but the eval's
// zones (`EVAL_ZONES`): the computed side is parsed from the text and rows the app gave.
//
//   node scripts/dates/compare.ts <work folder> <table.md> [main.json]
//
// main.json, written by hand from the same run on main, maps a quantity's prefix to how main
// does there ("same on main", "differs on main", "not on main"); a mismatch it does not cover
// says "not checked".
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EVAL_ZONES } from '../../src/lib/server/evals/clock.ts';
import { PERSONAS } from './matrix.ts';

const [work, tableFile, mainFile] = process.argv.slice(2);
const main: Record<string, string> =
  mainFile && existsSync(mainFile) ? JSON.parse(readFileSync(mainFile, 'utf8')) : {};
const MONTH = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December'
];
const kinds: Record<string, string> = JSON.parse(readFileSync(join(work, 'kinds.json'), 'utf8'));

interface Row {
  q: string;
  persona: string;
  zone: string;
  exp: string;
  got: string;
  evidence: string;
}
const rows: Row[] = [];
const add = (r: Row) => rows.push(r);
// JSON.stringify gives undefined for undefined, though typed as a string: a value one side lacks is
// a mismatch in the table, not a crash.
const str = (x: unknown) => (typeof x === 'string' ? x : (JSON.stringify(x) ?? 'undefined'));
const sortedMap = (m: Record<string, string | number>) =>
  Object.keys(m)
    .sort()
    .map((k) => `${k}=${m[k]}`)
    .join('; ');
const dur = (ms: number) => {
  const m = Math.round(ms / 60_000);
  return m >= 60 ? `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m` : `${m}m`;
};
const timesOf = (w: string) => (w === 'once' ? 1 : w === 'twice' ? 2 : Number(w.split(' ')[0]));

/**
 * The app_time tool's lines, parsed into the values hand.ts counts. Its lines come as the AI reads
 * them: no bullets, no indent.
 */
function parseBlock(text: string) {
  const lines = text.split('\n');
  const out: Record<string, unknown> = {};
  out.head = /\(([^)]*)\):$/.exec(lines[0])?.[1];
  out.coverageFrom = /app time from (\d{1,2} [A-Z][a-z]{2}(?: \d{4})?)/.exec(text)?.[1] ?? null;
  const one =
    /In front (.+?) in all, first at (\d\d:\d\d), last until (\d\d:\d\d); (\d+) switches/.exec(
      text
    );
  if (one) Object.assign(out, { total: one[1], first: one[2], last: one[3], switches: +one[4] });
  const many =
    /(\d+) days? with app time\. In front (.+?) a day on average \((.+?) in all\), about (\d+) switches a day/.exec(
      text
    );
  if (many)
    Object.assign(out, { nDays: +many[1], avg: many[2], total: many[3], avgSwitches: +many[4] });
  const usual = /starts around (\d\d:\d\d) and ends around (\d\d:\d\d)/.exec(text);
  if (usual) Object.assign(out, { usualStart: usual[1], usualEnd: usual[2] });
  const kinds: Record<string, string> = {};
  const apps: Record<string, string> = {};
  const byApp = lines.find((l) => l.startsWith('By app'));
  if (byApp)
    for (const m of byApp.matchAll(/(?:: |, |; )([^;:(]+?) \(([^)]+)\) (\d+h \d\dm|\d+m)/g)) {
      apps[m[1].trim()] = m[3];
      kinds[m[1].trim()] = m[2];
    }
  out.apps = apps;
  out.others = Number(/and (\d+) others/.exec(byApp ?? '')?.[1] ?? 0);
  out.kinds = kinds;
  const byKind = lines.find((l) => l.startsWith('By kind:'));
  out.byKind = Object.fromEntries(
    (byKind?.slice('By kind: '.length, -1).split(', ') ?? []).map((s) => {
      const m = /^(.+?) (\d+h \d\dm|\d+m)$/.exec(s)!;
      return [m[1], m[2]];
    })
  );
  const moves = lines.find((l) => l.startsWith('Moves made most:'));
  out.moves = Object.fromEntries(
    (moves?.slice('Moves made most: '.length, -1).split('; ') ?? []).map((s) => {
      const m = /^(.+ → .+?) (once|twice|\d+ times)$/.exec(s)!;
      return [m[1], timesOf(m[2])];
    })
  );
  const away = lines.find((l) => l.startsWith('Away'));
  out.away = away ? away.split('): ')[1].slice(0, -1).split(', ') : [];
  const i = lines.indexOf('Each day:');
  out.eachDay =
    i < 0
      ? []
      : lines
          .slice(i + 1)
          .filter((l) => /^\d{1,2} [A-Z][a-z]{2}(?: \d{4})?: .*switches/.test(l))
          .map((l) => l.replace(/, most in .*$/, ''));
  out.none = /^None\./m.test(text);
  return out;
}

for (const persona of PERSONAS)
  for (const [zone, off] of EVAL_ZONES) {
    const tag = `${persona}-${zone.replace('/', '_')}`;
    const appFile = join(work, `app-${tag}.json`);
    const handFile = join(work, `hand-${tag}.json`);
    if (!existsSync(appFile) || !existsSync(handFile)) {
      add({ q: 'run', persona, zone, exp: 'a run', got: 'missing', evidence: appFile });
      continue;
    }
    const a = JSON.parse(readFileSync(appFile, 'utf8'));
    const h = JSON.parse(readFileSync(handFile, 'utf8'));
    const ev = `${appFile.split('/').at(-1)} zone=${a.zone} pinned=${a.pinned}`;
    const row = (q: string, exp: unknown, got: unknown, evidence = ev) =>
      add({ q, persona, zone, exp: str(exp), got: str(got), evidence });
    const localMonth = (iso: string) => {
      const d = new Date(Date.parse(iso) + off * 3_600_000);
      return `${MONTH[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
    };
    const localDate = (iso: string) =>
      new Date(Date.parse(iso) + off * 3_600_000).toISOString().slice(0, 10);
    const localHour = (iso: string) =>
      new Date(Date.parse(iso) + off * 3_600_000).toISOString().slice(11, 13);

    // The run itself: the zone it saw, the pinned instant, no AI call.
    row('run: zone seen', zone, a.zone);
    row('run: AI calls', 0, a.aiCalls);
    row('harness: persona moment (personaNow)', h.pinned, a.personaNow);
    row(
      'harness: local weekday at the pinned instant',
      h.personaWeekday,
      h.localWeekday,
      `hand-${tag}.json localNow=${h.localNow}`
    );

    // 1. App time.
    const keys = ['today', 'yesterday', 'monday', 'lastWeek', 'thisWeek', 'everything'];
    keys.forEach((k, idx) => {
      const exp = h.appTime[k];
      const t = a.appTime[idx];
      const got = parseBlock(t.text);
      const q = (what: string) => `apptime ${k}: ${what}`;
      if (k !== 'everything')
        row(q('period from/to'), `${exp.from} / ${exp.to}`, `${t.period.from} / ${t.period.to}`);
      row(q('heading days'), exp.head, got.head);
      row(q('coverage from'), exp.coverageFrom, got.coverageFrom);
      if (exp.none || got.none) {
        row(q('has app time'), !exp.none, !got.none);
        return;
      }
      row(q('in front, in all'), exp.total, got.total);
      row(q('by app'), sortedMap(exp.apps), sortedMap(got.apps as Record<string, string>));
      row(q('by app: how many others'), exp.others, got.others);
      // Kinds come from the app (kinds.ts, through kinds.ts in this folder); the hand sum checks
      // the adding up.
      const byKind: Record<string, number> = {};
      for (const [app, ms] of Object.entries(exp.appsMs as Record<string, number>))
        byKind[kinds[app] ?? '?'] = (byKind[kinds[app] ?? '?'] ?? 0) + ms;
      row(
        q("by kind (hand sum over the app's kinds)"),
        sortedMap(Object.fromEntries(Object.entries(byKind).map(([kk, ms]) => [kk, dur(ms)]))),
        sortedMap(got.byKind as Record<string, string>)
      );
      row(
        q('moves made most'),
        sortedMap(exp.moves ?? {}),
        sortedMap(got.moves as Record<string, number>)
      );
      if (exp.oneDay) {
        row(q('first at'), exp.first, got.first);
        row(q('last until'), exp.last, got.last);
        row(q('switches'), exp.switches, got.switches);
        row(
          q('away (breaks of 15 min or more)'),
          exp.away.join(', '),
          (got.away as string[]).join(', ')
        );
      } else {
        row(q('days with app time'), exp.nDays, got.nDays);
        row(q('a day on average'), exp.avg, got.avg);
        row(q('switches a day'), exp.avgSwitches, got.avgSwitches);
        row(q('day usually starts'), exp.usualStart, got.usualStart);
        row(q('day usually ends'), exp.usualEnd, got.usualEnd);
        row(
          q('each day (total, switches, start to end)'),
          exp.eachDay.join(' | '),
          (got.eachDay as string[]).join(' | ')
        );
      }
    });

    // 2. Commits.
    for (const r of h.commits.repos) {
      const node = a.repoNodes.find((n: { label: string }) => n.label === r.repo);
      row(`commits ${r.repo}: count`, r.count, node?.facts.commits90d ?? null);
      row(`commits ${r.repo}: first`, r.first, node?.facts.firstCommit ?? null);
      row(`commits ${r.repo}: last`, r.last, node?.facts.lastCommit ?? null);
      const said = (a.commitEvidence as string[]).find((s) => s.startsWith(`${r.repo}: `));
      row(
        `commits ${r.repo}: local reveal line`,
        `${r.repo}: ${r.count} commits from ${r.first} to ${r.last}`,
        said ?? null
      );
    }
    const hoursLine = (a.summaryCommitLines as string[]).find((l) => l.startsWith('Commit hours'));
    const daysLine = (a.summaryCommitLines as string[]).find((l) =>
      l.startsWith('Commit weekdays')
    );
    row(
      'commits summary: commit-hours span',
      h.commits.span,
      /(from \S+ to \S+):/.exec(hoursLine ?? '')?.[1] ?? null
    );
    row(
      'commits summary: weekdays span',
      h.commits.span,
      /(from \S+ to \S+):/.exec(daysLine ?? '')?.[1] ?? null
    );
    const hist = (line: string | undefined) =>
      Object.fromEntries(
        (line?.split(': ').slice(1).join(': ').split(' ') ?? [])
          .map((kv) => kv.split(':'))
          .filter(([, v]) => v !== '0')
          .map(([kk, v]) => [kk, Number(v)])
      );
    const nonzero = (m: Record<string, number>) =>
      Object.fromEntries(Object.entries(m).filter(([, v]) => v));
    row(
      'commits summary: weekday counts',
      sortedMap(nonzero(h.commits.weekdays)),
      sortedMap(hist(daysLine))
    );
    row(
      'commits summary: hour counts',
      sortedMap(nonzero(h.commits.hours)),
      sortedMap(hist(hoursLine))
    );
    const best = (a.commitEvidence as string[]).find((s) => / commits at /.test(s));
    row(
      'commits reveal: best-hour span',
      h.commits.span,
      /(from \S+ to \S+)/.exec(best ?? '')?.[1] ?? null
    );

    // 3. "Since" on the lines recall sends.
    const seen = new Set<string>();
    for (const { lines } of a.recalled)
      for (const line of lines as string[]) {
        const m =
          /^(.*) \((?:since ([A-Z][a-z]+ \d{4})(?:, until ([A-Z][a-z]+ \d{4}))?|new since ([A-Z][a-z]+ \d{4})|Uuli stopped seeing this in ([A-Z][a-z]+ \d{4}))\)(?: \(Uuli's guess\))?$/.exec(
            line
          );
        if (!m || seen.has(m[1])) continue;
        seen.add(m[1]);
        const b = a.lines.find((x: { statement: string }) => x.statement === m[1]);
        if (!b) continue;
        if (m[2]) row(`line since: "${m[1]}"`, localMonth(b.since), m[2], `${ev} since=${b.since}`);
        if (m[3]) row(`line until: "${m[1]}"`, localMonth(b.until), m[3], `${ev} until=${b.until}`);
      }
    // Lines recall did not send: the month of the stored instant in UTC beside the local month,
    // so a line whose month differs by zone shows even when no question sent it.
    for (const b of a.lines as { statement: string; since: string; until: string | null }[]) {
      if (seen.has(b.statement)) continue;
      const utcMonth = (iso: string) => {
        const d = new Date(iso);
        return `${MONTH[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
      };
      row(
        `line since, not sent (month in UTC): "${b.statement}"`,
        localMonth(b.since),
        utcMonth(b.since),
        `${ev} since=${b.since}`
      );
      if (b.until)
        row(
          `line until, not sent (month in UTC): "${b.statement}"`,
          localMonth(b.until),
          utcMonth(b.until),
          `${ev} until=${b.until}`
        );
    }

    // 4. Day boundaries: messages and chat alerts per local hour, today and yesterday.
    for (const d of a.days) {
      const exp = Object.fromEntries(
        Object.entries(h.messagesPerHour as Record<string, number>)
          .filter(([kk]) => kk.startsWith(d.date))
          .map(([kk, n]) => [kk.slice(11), n])
      );
      const got: Record<string, number> = {};
      for (const m of d.moments)
        if (m.kind === 'message' || m.kind === 'alert')
          got[localHour(m.at)] = (got[localHour(m.at)] ?? 0) + 1;
      row(
        `day ${d.date === h.today ? 'today' : 'yesterday'}: messages and alerts per local hour`,
        sortedMap(exp),
        sortedMap(got)
      );
      const wrong = d.moments.filter((m: { at: string }) => localDate(m.at) !== d.date).length;
      row(
        `day ${d.date === h.today ? 'today' : 'yesterday'}: moments on another local day`,
        0,
        wrong,
        `${ev} of ${d.moments.length} moments`
      );
      const listed = d.dayList.find((x: { day: string }) => x.day === d.date)?.n ?? 0;
      row(
        `day ${d.date === h.today ? 'today' : 'yesterday'}: day list count (SQL, zone) vs the day's moments (JS local day)`,
        d.moments.length,
        listed
      );
      const block = a.dayBlocks[d.date === h.today ? 0 : 1].text as string;
      const hoursWith = block
        .split('\n')
        .filter((l: string) => /^\d\d:00 /.test(l) && / messages? \(/.test(l))
        .map((l: string) => l.slice(0, 2))
        .sort()
        .join(',');
      // The day block shows only the lines the chat's gate keeps.
      const kept = Object.keys(h.keptPerHour as Record<string, number>)
        .filter((kk) => kk.startsWith(d.date))
        .map((kk) => kk.slice(11));
      row(
        `day ${d.date === h.today ? 'today' : 'yesterday'}: hours with messages in the chat's day block`,
        kept.sort().join(','),
        hoursWith
      );
      row(
        `day ${d.date === h.today ? 'today' : 'yesterday'}: the day block's date`,
        d.date,
        /^Their day, \w+, (\w+ \d+)/.exec(block)?.[1] ?? null,
        ev
      );
    }
  }

// read_day's first line says "Their day, Thursday, November 19": put the expected in that form.
for (const r of rows)
  if (r.q.endsWith("the day block's date") && /^\d{4}-\d\d-\d\d$/.test(r.exp)) {
    const [, mo, d] = r.exp.split('-').map(Number);
    r.exp = `${MONTH[mo - 1]} ${d}`;
  }

const mainOf = (r: Row) =>
  r.exp === r.got
    ? ''
    : (Object.entries(main).find(([prefix]) => r.q.startsWith(prefix))?.[1] ?? 'not checked');
const esc = (s: string) => s.replace(/\|/g, '\\|').replace(/\n/g, ' ');
const md = [
  '| quantity | persona | zone | expected (hand) | computed | match | evidence | main |',
  '| --- | --- | --- | --- | --- | --- | --- | --- |',
  ...rows.map(
    (r) =>
      `| ${esc(r.q)} | ${r.persona} | ${r.zone} | ${esc(r.exp)} | ${esc(r.got)} | ${r.exp === r.got ? 'yes' : 'NO'} | ${esc(r.evidence)} | ${mainOf(r)} |`
  )
];
writeFileSync(tableFile, md.join('\n') + '\n');
const tally = new Map<string, { n: number; bad: number }>();
for (const r of rows) {
  const k = `${r.persona} ${r.zone}`;
  const t = tally.get(k) ?? { n: 0, bad: 0 };
  t.n++;
  if (r.exp !== r.got) t.bad++;
  tally.set(k, t);
}
for (const [k, t] of tally) console.log(`${k}: ${t.n - t.bad} match, ${t.bad} mismatch, of ${t.n}`);
console.log(
  `rows ${rows.length}, mismatches ${rows.filter((r) => r.exp !== r.got).length} -> ${tableFile}`
);
