// The expected numbers, counted by hand from a persona file (sandbox only, nothing ships). It
// reads tools/persona-env/personas/<name>.json and imports nothing from the app except the pinned
// instant (`evalNowFor`) and the zone's offset (`EVAL_ZONES`), so an expected value is never the
// app's own answer. The one exception is the built-in guard words (`@uuli/funnel`): a line they
// hold never reaches the chat's day block, so the hours it shows are counted without it. Local time is the zone's offset added to UTC (none of the eval's zones has
// daylight saving, which a test checks against `Intl`), read back with UTC getters, so this
// process's own TZ plays no part.
//
//   node scripts/dates/hand.ts <persona.json> <eval zone> <out.json>
//
// The rules counted here are the ones apps/core/src/lib/server/apptime/CLAUDE.md and the build's
// comments state: the pattern repeats each day from `days` back to today, a stretch is written only
// when it ends by the build's minute, stretches of one app under two minutes apart are one, a
// switch is a move to another app under 15 minutes after the last, a gap of 15 minutes or more is
// time away, a day starts after its longest break and ends where it begins, weeks start on Monday.
import { readFileSync, writeFileSync } from 'node:fs';
import { BUILTIN_KEYWORDS, keywordPattern } from '@uuli/funnel';
import { EVAL_ZONES, evalNowFor } from '../../src/lib/server/evals/clock.ts';

const [personaPath, zoneArg, file] = process.argv.slice(2);
const evalZone = EVAL_ZONES.find(([zone]) => zone === zoneArg);
if (!personaPath || !evalZone || !file) {
  console.error(
    `Usage: hand.ts <persona.json> <${EVAL_ZONES.map(([zone]) => zone).join('|')}> <out.json>`
  );
  process.exit(1);
}
const [zone, offsetHours] = evalZone;
const p = JSON.parse(readFileSync(personaPath, 'utf8')) as {
  name: string;
  weekday: number;
  appTime?: { days: number; pattern: [string, number, string][] };
  repos: { path: string; commits: [number, string, { author?: string }?][] }[];
  people: { name: string; app: string }[];
  threads: { with: string; lines: [number, number, string, string][] }[];
  strangers: [number, number, string, string][];
  alerts: [number, number, string, string, string, string][];
};
const OFF = offsetHours * 3_600_000;
const MIN = 60_000;
const DAY = 86_400_000;

// The pinned instant, the same one the build runs on: 22:00 local on the persona's eval day.
const P = Date.parse(evalNowFor(p.weekday, zone));

const L = (utc: number) => utc + OFF; // UTC ms to local wall-clock ms
const U = (local: number) => local - OFF;
const dow = (l: number) => new Date(l).getUTCDay();
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const two = (n: number) => String(n).padStart(2, '0');
// A day as the app writes one ("23 Nov"), with the year only outside the year now is in.
const sayDay = (l: number) => {
  const d = new Date(l);
  const y = d.getUTCFullYear();
  return `${d.getUTCDate()} ${MON[d.getUTCMonth()]}${y === new Date(nowL).getUTCFullYear() ? '' : ` ${y}`}`;
};
const isoDay = (l: number) => {
  const d = new Date(l);
  return `${d.getUTCFullYear()}-${two(d.getUTCMonth() + 1)}-${two(d.getUTCDate())}`;
};
const clock = (l: number) => {
  const d = new Date(l);
  return `${two(d.getUTCHours())}:${two(d.getUTCMinutes())}`;
};
const dur = (ms: number) => {
  if (ms < MIN) return 'under a minute';
  const m = Math.round(ms / MIN);
  return m >= 60 ? `${Math.floor(m / 60)}h ${two(m % 60)}m` : `${m}m`;
};
const midnight = (l: number) => Math.floor(l / DAY) * DAY;

const nowL = L(P);
const todayL = midnight(nowL);

// The stretches the build writes, in local wall-clock ms.
type S = { app: string; s: number; e: number };
const stretches: S[] = [];
if (p.appTime)
  for (let d = -p.appTime.days; d <= 0; d++)
    for (const [hhmm, len, app] of p.appTime.pattern) {
      const [h, m] = hhmm.split(':').map(Number);
      const s = todayL + d * DAY + (h * 60 + m) * MIN;
      const e = s + len * MIN;
      if (e <= nowL) stretches.push({ app, s, e });
    }
const firstL = stretches.length ? Math.min(...stretches.map((x) => x.s)) : null;

function mergeRuns(list: S[]): S[] {
  const out: S[] = [];
  for (const x of [...list].sort((a, b) => a.s - b.s)) {
    const last = out.at(-1);
    if (last && last.app === x.app && x.s - last.e < 2 * MIN) last.e = Math.max(last.e, x.e);
    else out.push({ ...x });
  }
  return out;
}
function switchesOf(m: S[]) {
  const moves = new Map<string, number>();
  let n = 0;
  for (let i = 1; i < m.length; i++)
    if (m[i].app !== m[i - 1].app && m[i].s - m[i - 1].e < 15 * MIN) {
      n++;
      const k = `${m[i - 1].app} → ${m[i].app}`;
      moves.set(k, (moves.get(k) ?? 0) + 1);
    }
  return { n, moves };
}
const byApp = (list: S[]) => {
  const t = new Map<string, number>();
  for (const x of list) t.set(x.app, (t.get(x.app) ?? 0) + x.e - x.s);
  return t;
};
/** A day's start and end around its longest break, the break round midnight included. */
function bounds(list: S[]) {
  const m = mergeRuns(list);
  let from = m.at(-1)!.e;
  let to = m[0].s + DAY;
  for (let i = 1; i < m.length; i++)
    if (m[i].s - m[i - 1].e > to - from) {
      from = m[i - 1].e;
      to = m[i].s;
    }
  return { first: clock(to), last: clock(from), longestBreak: `${clock(from)} to ${clock(to)}` };
}

/** The moves said: the eight made most, ties in the order first made. */
const top8 = (m: Map<string, number>) =>
  Object.fromEntries([...m].sort((a, b) => b[1] - a[1]).slice(0, 8));

function period(fromL: number, toL: number, label: string) {
  const kept = stretches
    .filter((x) => x.e > fromL && x.s < toL)
    .map((x) => ({ app: x.app, s: Math.max(x.s, fromL), e: Math.min(x.e, toL) }));
  const days = new Map<number, S[]>();
  for (const x of kept) days.set(midnight(x.s), [...(days.get(midnight(x.s)) ?? []), x]);
  const total = kept.reduce((a, x) => a + x.e - x.s, 0);
  const ranked = [...byApp(kept)].sort((a, b) => b[1] - a[1]);
  const apps = Object.fromEntries(ranked.slice(0, 12).map(([a, ms]) => [a, dur(ms)]));
  const others = ranked.length - Math.min(ranked.length, 12);
  const head = `${sayDay(fromL)} to ${sayDay(toL - 1)}`;
  const base = {
    label,
    from: new Date(U(fromL)).toISOString(),
    to: new Date(U(toL)).toISOString(),
    head,
    coverageFrom: firstL === null ? null : sayDay(firstL),
    total: dur(total),
    apps,
    others,
    appsMs: Object.fromEntries(byApp(kept)),
    nDays: days.size
  };
  if (!kept.length) return { ...base, none: true };
  if (midnight(fromL) === midnight(toL - 1)) {
    const m = mergeRuns(kept);
    const sw = switchesOf(m);
    const away: string[] = [];
    for (let i = 1; i < m.length; i++)
      if (m[i].s - m[i - 1].e >= 15 * MIN) away.push(`${clock(m[i - 1].e)} to ${clock(m[i].s)}`);
    return {
      ...base,
      oneDay: true,
      first: clock(m[0].s),
      last: clock(m.at(-1)!.e),
      switches: sw.n,
      moves: top8(sw.moves),
      away
    };
  }
  const per = [...days]
    .sort((a, b) => a[0] - b[0])
    .map(([d, list]) => {
      const ms = list.reduce((a, x) => a + x.e - x.s, 0);
      const b = bounds(list);
      return {
        day: sayDay(d),
        ms,
        switches: switchesOf(mergeRuns(list)).n,
        first: b.first,
        last: b.last,
        longestBreak: b.longestBreak
      };
    });
  const med = (xs: string[]) => [...xs].sort()[Math.floor(xs.length / 2)];
  const full = per.filter((d) => d.ms >= 30 * MIN);
  return {
    ...base,
    oneDay: false,
    moves: top8(switchesOf(mergeRuns(kept)).moves),
    avg: dur(total / per.length),
    avgSwitches: Math.round(per.reduce((a, d) => a + d.switches, 0) / per.length),
    usualStart: full.length ? med(full.map((d) => d.first)) : null,
    usualEnd: full.length ? med(full.map((d) => d.last)) : null,
    eachDay: per.map(
      (d) => `${d.day}: ${dur(d.ms)}, ${d.switches} switches, ${d.first} to ${d.last}`
    ),
    longestBreaks: [...new Set(per.map((d) => d.longestBreak))]
  };
}

const monday = todayL - ((dow(todayL) + 6) % 7) * DAY;
const backToMonday = (dow(todayL) - 1 + 7) % 7;
const named = todayL - backToMonday * DAY;
const appTime = {
  today: period(todayL, nowL, 'today'),
  yesterday: period(todayL - DAY, todayL, 'yesterday'),
  monday: period(named, Math.min(named + DAY, nowL), sayDay(named)),
  lastWeek: period(monday - 7 * DAY, monday, 'last week'),
  thisWeek: period(monday, nowL, 'this week'),
  everything: firstL === null ? null : period(midnight(firstL), nowL, 'everything Uuli has')
};

// Commits: each written at 15:00 local on its day; the persona's own are those with no other
// author. The scan reads 90 days back from the persona's moment, so older ones are not counted.
const own = p.repos.map((r) => {
  const mine = r.commits
    .filter(([, , o]) => !o?.author || o.author.startsWith(p.name))
    .filter(([d]) => U(todayL + d * DAY + 15 * 3_600_000) >= P - 90 * DAY);
  const days = mine.map(([d]) => todayL + d * DAY + 15 * 3_600_000);
  return {
    repo: r.path.split('/').at(-1)!,
    count: mine.length,
    first: days.length ? isoDay(Math.min(...days)) : null,
    last: days.length ? isoDay(Math.max(...days)) : null,
    at: days
  };
});
const allAt = own.flatMap((r) => r.at);
const weekdays: Record<string, number> = { Mon: 0, Tue: 0, Wed: 0, Thu: 0, Fri: 0, Sat: 0, Sun: 0 };
const hours: Record<string, number> = {};
for (const t of allAt) {
  weekdays[DOW[dow(t)]]++;
  const h = `h${two(new Date(t).getUTCHours())}`;
  hours[h] = (hours[h] ?? 0) + 1;
}
const commits = {
  repos: own.map(({ at, ...r }) => r),
  span: allAt.length ? `from ${isoDay(Math.min(...allAt))} to ${isoDay(Math.max(...allAt))}` : null,
  total: allAt.length,
  weekdays,
  hours
};

// Messages and chat alerts per local day and hour: a thread's line i is i * 3 minutes past its
// hour; a stranger's text is a one-line Messages thread; alerts by their hour.
// keptPerHour counts only the lines no built-in guard word holds, which the chat's day block shows.
const GUARD_WORDS = Object.values(BUILTIN_KEYWORDS)
  .flat()
  .map((w) => keywordPattern(w));
const held = (text: string) => GUARD_WORDS.some((re) => re.test(text.toLowerCase()));
const perHour: Record<string, number> = {};
const keptPerHour: Record<string, number> = {};
const bump = (day: number, hour: number, minute: number, text: string) => {
  const l = todayL + day * DAY + (hour * 60 + minute) * MIN;
  const k = `${isoDay(l)} ${two(new Date(l).getUTCHours())}`;
  perHour[k] = (perHour[k] ?? 0) + 1;
  if (!held(text)) keptPerHour[k] = (keptPerHour[k] ?? 0) + 1;
};
for (const t of p.threads) {
  const who = p.people.find((x) => x.name === t.with);
  if (who?.app !== 'Messages' && who?.app !== 'WhatsApp') continue;
  t.lines.forEach(([day, hour, , text], i) => {
    if (day >= -1) bump(day, hour, i * 3, text);
  });
}
for (const [day, hour, app, text] of p.strangers)
  if (app === 'Messages' && day >= -1) bump(day, hour, 0, text);
for (const [day, hour, ...words] of p.alerts) if (day >= -1) bump(day, hour, 0, words.join(' '));

writeFileSync(
  file,
  JSON.stringify(
    {
      zone,
      offsetHours,
      pinned: new Date(P).toISOString(),
      localNow: `${isoDay(nowL)} ${clock(nowL)}`,
      localWeekday: DOW[dow(nowL)],
      personaWeekday: DOW[p.weekday],
      today: isoDay(todayL),
      yesterday: isoDay(todayL - DAY),
      appTime,
      commits,
      messagesPerHour: perHour,
      keptPerHour
    },
    null,
    2
  )
);
console.log(`hand: zone=${zone} pinned=${new Date(P).toISOString()} -> ${file}`);
