// What the Usage page reads from /api/usage, and the rows it makes from it. Pure: no fetch, no DOM.
// Fields marked optional can be missing from a report. The page then says so and never shows a zero.
import { addDays, clock, dateWords, dayOf, startOfDay } from '@uuli/contract';
import { AI_NAME } from '../chats/progress.ts';
import { acpMark, type ProviderMarkId } from '../chats/provider-marks.ts';
import { ACP_PRESET_UI } from '../settings/acp-presets.ts';
import { formatShare } from '../ui/format.ts';
import type { Efficiency } from './efficiency.ts';
import { KEEP_DAYS, previousWords, type DayRange, type PagePeriod, type Span } from './span.ts';

export const ALL = 'All providers';
/** Requests to an ACP agent from before Uuli kept which one, when its connection is gone. */
export const UNKNOWN_ACP = 'Unknown ACP agent';
/** The step that combines a team's work, in the agent breakdown. */
export const INTEGRATION = 'Uuli';

export interface Counts {
  requests: number;
  reported: number;
  failedWithoutCount: number;
  tokens: number;
  input: number;
  output: number;
  inputReports: number;
  outputReports: number;
  unsplit: number;
  cacheRead?: number;
  cacheWrite?: number;
  /** How many requests reported each cache count. Tells a true zero from a missing one. */
  cacheReadReports?: number;
  cacheWriteReports?: number;
}
/** The same count over the same length of time, just before this one. */
type Earlier = Pick<Counts, 'tokens' | 'requests' | 'reported'>;
type Named = Counts & { name: string; previous?: Earlier };

export type AgentFaceInfo = {
  id: string;
  name: string;
  icon: string;
  role: string;
  removed: boolean;
};

export interface WorkflowGroup {
  name: string;
  key: string;
  face?: AgentFaceInfo | null;
  tokens: number;
  rework: number;
  requests: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  reported?: number;
  inputReports?: number;
  outputReports?: number;
  cacheReadReports?: number;
  cacheWriteReports?: number;
  /** Left out by an older report. */
  efficiency?: Efficiency;
}

export interface UsageView {
  name: string;
  totals: Counts;
  buckets: (Counts & { at: number })[];
  largest: {
    at: number;
    feature: string;
    provider: string;
    model: string | null;
    tokens: number;
    input: number | null;
    output: number | null;
  }[];
  features: Named[];
  /** A null model was not recorded. */
  models?: (Counts & { provider: string; model: string | null; previous?: Earlier })[];
  previous?: Earlier | null;
}

export interface UsageReport {
  period: PagePeriod | 'custom';
  /** The calendar days covered, both included. None for 24h, which is elapsed hours. */
  days?: DayRange | null;
  until: number;
  /** Complete when the ledger reaches back past the whole earlier period. */
  comparison?: { from: number; until: number; complete: boolean };
  /** Requests before `limit` are deleted. `first` is the oldest one still kept, if any. */
  coverage?: { limit: number; first: number | null };
  /** All providers first, then one for each. */
  views: UsageView[];
  workflowUsage: { 'By Workflow': WorkflowGroup[]; 'By Agent': WorkflowGroup[] };
}

export const LENSES = ['Providers', 'Models', 'Features', 'Workflows', 'Agents'] as const;
export type Lens = (typeof LENSES)[number];

interface Unsure {
  now: boolean;
  before: boolean;
  /** What those requests have no record of. */
  lacks: string;
}

/** A null count was never reported. */
export interface Row {
  key: string;
  name: string;
  note?: string;
  face?: AgentFaceInfo | null;
  provider?: string;
  rest?: boolean;
  requests: number;
  reported?: number;
  tokens: number | null;
  input: number | null;
  output: number | null;
  cacheRead: number | null;
  cacheWrite: number | null;
  rework?: number;
  before?: Earlier;
  /** Other requests, now or before, that may be this row's: one side has no model or no agent. */
  unsure?: Unsure;
  /** How many requests reported each count, where that is known. */
  reports?: Partial<Record<Count, number>>;
}

/** Some requests that reported a total left this count out, so it is the least it can be. */
export const partial = (row: Row, count: Count) =>
  row[count] !== null && (row.reports?.[count] ?? Infinity) < (row.reported ?? 0);

// Older rows have a count with no number of reports beside it. Zero there can mean either.
const known = (value: number | undefined, reports: number | undefined) =>
  value === undefined || (reports === undefined ? !value : !reports) ? null : value;

export function countsRow(key: string, name: string, c: Counts, more: Partial<Row> = {}): Row {
  // No requests used nothing, which is a true zero. Requests without counts are unknown.
  const read = (value: number | undefined, reports: number | undefined) =>
    c.requests ? known(value, reports) : 0;
  return {
    key,
    name,
    requests: c.requests,
    reported: c.reported,
    tokens: read(c.tokens, c.reported),
    input: read(c.input, c.inputReports),
    output: read(c.output, c.outputReports),
    cacheRead: read(c.cacheRead, c.cacheReadReports),
    cacheWrite: read(c.cacheWrite, c.cacheWriteReports),
    reports: {
      input: c.inputReports,
      output: c.outputReports,
      cacheRead: c.cacheReadReports,
      cacheWrite: c.cacheWriteReports
    },
    ...more
  };
}

export function groupRow(g: WorkflowGroup): Row {
  return {
    key: g.key,
    name: g.name,
    face: g.face,
    requests: g.requests,
    reported: g.reported,
    tokens: known(g.tokens, g.reported),
    input: known(g.input, g.inputReports),
    output: known(g.output, g.outputReports),
    cacheRead: known(g.cacheRead, g.cacheReadReports),
    cacheWrite: known(g.cacheWrite, g.cacheWriteReports),
    reports: {
      input: g.inputReports,
      output: g.outputReports,
      cacheRead: g.cacheReadReports,
      cacheWrite: g.cacheWriteReports
    },
    rework: g.rework
  };
}

/** Each count, and the field that says how many requests reported it. */
const REPORTS = {
  tokens: 'reported',
  input: 'inputReports',
  output: 'outputReports',
  cacheRead: 'cacheReadReports',
  cacheWrite: 'cacheWriteReports'
} as const;
export type Count = keyof typeof REPORTS;

// Workflows and agents cover only part of the period. Show the remainder so the rows add up.
function withRest(groups: WorkflowGroup[], all: Counts): Row[] {
  const rows = groups.map(groupRow);
  const sum = (read: (g: WorkflowGroup) => number) => groups.reduce((n, g) => n + read(g), 0);
  const requests = all.requests - sum((g) => g.requests);
  if (requests <= 0) return rows;
  // Older groups can lack a number of reports. Take the most they can have reported, so a zero
  // shows only when a request outside them reported it.
  const left = (count: Count) => {
    const field = REPORTS[count];
    const value = Math.max(0, (all[count] ?? 0) - sum((g) => g[count]));
    const most = sum((g) => g[field] ?? g.reported ?? g.requests);
    return value || (all[field] ?? 0) > most ? value : null;
  };
  // Known only when every group says how many of its requests reported the count.
  const remaining = (count: Count) => {
    const field = REPORTS[count];
    const total = all[field];
    return total === undefined || groups.some((g) => g[field] === undefined)
      ? undefined
      : Math.max(0, total - sum((g) => g[field]!));
  };
  return [
    ...rows,
    {
      key: 'rest',
      name: 'Outside a workflow',
      rest: true,
      requests,
      reported: remaining('tokens'),
      reports: {
        input: remaining('input'),
        output: remaining('output'),
        cacheRead: remaining('cacheRead'),
        cacheWrite: remaining('cacheWrite')
      },
      tokens: left('tokens'),
      input: left('input'),
      output: left('output'),
      cacheRead: left('cacheRead'),
      cacheWrite: left('cacheWrite')
    }
  ];
}

/**
 * Used in this period, or only in the one before, which shows as a drop. An earlier period that is
 * not known in full claims no change, so what was used only then is left out.
 */
export const listed = (
  report: Pick<UsageReport, 'comparison'>,
  now: Pick<Counts, 'requests'>,
  before?: Earlier | null
) => !!now.requests || (!!report.comparison?.complete && !!before?.requests);

/** What a row with no requests now had before. Nothing for a row that is still in use. */
export function goneNote({ requests, tokens, before }: Row) {
  if (requests || !before?.requests) return;
  const now = tokens === null ? 'Not known now' : 'No requests now';
  const asked = before.requests.toLocaleString();
  if (!before.reported)
    return `${now} · ${asked} ${before.requests === 1 ? 'request' : 'requests'} before, none counted`;
  const counted =
    before.reported < before.requests
      ? `, ${before.reported.toLocaleString()} of ${asked} counted`
      : '';
  return `${now} · ${before.tokens.toLocaleString()} tokens before${counted}`;
}

type Model = NonNullable<UsageView['models']>[number];
type Used = { requests: number; previous?: Earlier | null };

// An ACP agent has no set style. Requests with no agent recorded may be any agent's, and no other AI's.
const ofAgent = (unknown: string, name: string) =>
  unknown === UNKNOWN_ACP && !Object.hasOwn(STYLE, name);
const mayShare = (a: string, b: string) => ofAgent(a, b) || ofAgent(b, a);
/** The views whose requests may belong to this one. All providers already holds every request. */
const twins = (report: UsageReport, name: string) =>
  name === ALL ? [] : report.views.slice(1).filter((v) => mayShare(v.name, name));

const unsureOf = (others: Used[], lacks: string): Unsure => ({
  now: others.some((o) => o.requests),
  before: others.some((o) => o.previous?.requests),
  lacks
});
const agentUnsure = (report: UsageReport, view: UsageView) =>
  unsureOf(
    twins(report, view.name).map((v) => ({ ...v.totals, previous: v.previous })),
    'agent'
  );

/** Requests now that lack a name may be this row's, so its zeros are not known. */
const hideZeros = (row: Row, hidden: boolean): Row =>
  row.requests || !hidden
    ? row
    : { ...row, tokens: null, input: null, output: null, cacheRead: null, cacheWrite: null };

/** One provider's totals, or the whole view's, as a row. */
export function viewRow(report: UsageReport, view: UsageView, key = view.name, name = key): Row {
  const unsure = agentUnsure(report, view);
  const row = countsRow(key, name, view.totals, { before: view.previous ?? undefined, unsure });
  return hideZeros(row, view.name !== UNKNOWN_ACP && unsure.now);
}

/**
 * Requests with no model recorded may be any named model's of the same AI, and requests with no
 * agent recorded may be any ACP agent's. When an AI starts or stops recording names, use moves
 * between those rows without changing.
 */
function modelRow(m: Model, models: Model[]): Row {
  const noModel = models.filter(
    (o) => o.provider === m.provider && (o.model === null) !== (m.model === null)
  );
  const noAgent = models.filter(
    (o) =>
      mayShare(o.provider, m.provider) &&
      (o.model === m.model || o.model === null || m.model === null)
  );
  const used = (list: Used[]) => list.some((o) => o.requests || o.previous?.requests);
  const lacks = [used(noModel) && 'model', used(noAgent) && 'agent'].filter(Boolean).join(' or ');
  const row = countsRow(JSON.stringify([m.provider, m.model]), m.model ?? 'Model not recorded', m, {
    provider: m.provider,
    note: m.provider,
    before: m.previous,
    unsure: unsureOf([...noModel, ...noAgent], lacks)
  });
  // Only requests that say less than this row can hold some of its own.
  const hidden = [...noModel, ...noAgent].some(
    (o) =>
      o.requests &&
      (o.model === null || o.model === m.model) &&
      (o.provider === m.provider || o.provider === UNKNOWN_ACP)
  );
  return hideZeros(row, hidden);
}

/** The rows for one grouping, or why there are none. */
export function breakdown(
  report: UsageReport,
  view: UsageView,
  lens: Lens
): { rows: Row[]; why?: string } {
  if (lens === 'Providers') {
    const views = view.name === ALL ? report.views.slice(1) : [view];
    return {
      rows: views
        .filter((v) => listed(report, v.totals, v.previous))
        .map((v) => ({ ...viewRow(report, v), provider: v.name }))
    };
  }
  if (lens === 'Features')
    return {
      rows: view.features
        .filter((f) => listed(report, f, f.previous))
        .map((f) => {
          const same = twins(report, view.name).flatMap((v) =>
            v.features.filter((o) => o.name === f.name)
          );
          const unsure = unsureOf(same, 'agent');
          const row = countsRow(f.name, f.name, f, { before: f.previous, unsure });
          return hideZeros(row, view.name !== UNKNOWN_ACP && unsure.now);
        })
    };
  if (lens === 'Models')
    return view.models
      ? {
          rows: view.models
            .filter((m) => listed(report, m, m.previous))
            .map((m) =>
              modelRow(m, [
                ...view.models!,
                ...twins(report, view.name).flatMap((v) => v.models ?? [])
              ])
            )
        }
      : { rows: [], why: 'This report has no model breakdown.' };
  // The workflow report covers every provider together.
  if (view.name !== ALL)
    return { rows: [], why: 'Choose All providers to see ' + lens.toLowerCase() + '.' };
  const groups = report.workflowUsage[lens === 'Workflows' ? 'By Workflow' : 'By Agent'];
  if (!groups.length) return { rows: [], why: 'No workflow ran in this period.' };
  return { rows: withRest(groups, view.totals) };
}

export type SortKey = 'name' | Count;
/** Missing counts stay last in both directions, and so does the remainder. */
export function sortRows(rows: Row[], key: SortKey, down: boolean) {
  const sign = down ? -1 : 1;
  return rows.toSorted((a, b) => {
    if (!!a.rest !== !!b.rest) return a.rest ? 1 : -1;
    if (key === 'name') return sign * a.name.localeCompare(b.name);
    const x = a[key],
      y = b[key];
    if (x === null || y === null) return Number(x === null) - Number(y === null);
    return sign * (x - y) || a.name.localeCompare(b.name);
  });
}

/** The span a report answers. */
export const spanOf = (r: Pick<UsageReport, 'period' | 'days'>): Span | undefined =>
  r.period === 'custom' ? (r.days ?? undefined) : r.period;
/** One column for each hour: the last 24 hours, or a single chosen day. */
export const hourly = (r: Pick<UsageReport, 'period' | 'days'>) =>
  r.period === '24h' || (!!r.days && r.days.from === r.days.to);

/** Before this, no request is kept, so an empty hour or day says nothing about what was used. */
export const knownFrom = ({ coverage: c }: Pick<UsageReport, 'coverage'>) =>
  c ? Math.max(c.limit, c.first ?? 0) : 0;
/** What the report cannot answer for, when the ledger does not reach back to its first day. */
export function coverageNote(
  report: Pick<UsageReport, 'coverage'> & { views: { buckets: { at: number }[] }[] }
) {
  const start = report.views[0]?.buckets[0]?.at;
  const c = report.coverage;
  if (start === undefined || !c) return;
  if (start < c.limit)
    return `Uuli keeps ${KEEP_DAYS} days of requests. Usage before ${dateWords(new Date(c.limit))} is no longer here.`;
  if (c.first !== null && dayOf(c.first) > dayOf(start))
    return `The oldest request Uuli has kept is from ${dateWords(dayOf(c.first))}. Usage before then is unknown.`;
}

export interface Change {
  way: 'up' | 'down' | 'same' | 'none';
  /** The whole sentence. */
  text: string;
  /** The same in a table cell. A "~" means some requests on either side had no count, model or agent. */
  short: string;
}
const NONE = { way: 'none', short: '–' } as const;

/**
 * One count set against the same one a period earlier. No requests is a true zero. Requests without
 * counts are unknown, so a total that leaves some out is the least it can be: the change is then "at
 * least" this much when nothing missing could shrink it, and otherwise only about what was counted.
 * Where requests that may belong to either row could undo the change, claim none.
 */
function compare(
  now: Earlier,
  before: Earlier,
  than: string,
  unsure: Unsure = { now: false, before: false, lacks: '' }
): Change | undefined {
  if (now.requests ? !now.reported : !before.requests) return;
  if (before.requests && !before.reported) return { ...NONE, text: 'No counts from ' + than };
  const diff = now.tokens - before.tokens;
  if ((diff >= 0 && unsure.before) || (diff <= 0 && unsure.now))
    return {
      ...NONE,
      text: `Some requests have no ${unsure.lacks} recorded, so it can’t compare with ${than}`
    };
  const nowPart = now.reported < now.requests;
  const beforePart = before.reported < before.requests;
  const part = nowPart || beforePart || unsure.now || unsure.before;
  const about = part ? '~' : '';
  const say = (words: string) =>
    part ? 'Counted tokens ' + words : words[0].toUpperCase() + words.slice(1);
  if (!diff) return { way: 'same', text: say('same as ') + than, short: about + '0%' };
  const way = diff > 0 ? 'up' : 'down';
  if (!before.tokens)
    return {
      way,
      text: say('up from 0 in ') + than,
      short: before.requests ? about + 'From 0' : 'New'
    };
  const size = formatShare(Math.abs(diff), before.tokens);
  const short = about + (diff > 0 ? '+' : '−') + size;
  // Nothing now is down by all of it, however much more was used before.
  if (!now.requests) return { way, text: 'Down 100% from ' + than, short: '−100%' };
  // Rounded down, so "at least" stays true.
  const least = Math.floor((100 * Math.abs(diff)) / before.tokens);
  const sure = part && least && !(diff > 0 ? beforePart : nowPart);
  const text = sure
    ? (diff > 0 ? 'Up' : 'Down') + ' at least ' + least + '% from '
    : say(way + ' ' + size + ' from ');
  return { way, text: text + than, short };
}

/** How this period compares with the one before it. Nothing when the report has no earlier period. */
export function change(report: UsageReport, view: UsageView): Change | undefined {
  const before = view.previous;
  const span = spanOf(report);
  const { comparison, coverage } = report;
  if (!before || !span || !comparison) return;
  const than = previousWords(span);
  if (comparison.complete) return compare(view.totals, before, than, agentUnsure(report, view));
  if (!view.totals.reported) return;
  if (coverage && comparison.from < coverage.limit)
    return { ...NONE, text: `Uuli keeps ${KEEP_DAYS} days, so it can’t compare with ${than}` };
  // The ledger starts partway through, so the earlier total may be short. Claim no change.
  return { ...NONE, text: 'Not enough history to compare with ' + than };
}

/** Rows show a change only when the earlier period is known in full and the rows carry it. */
export const comparesRows = (report: UsageReport, rows: Row[]) =>
  !!report.comparison?.complete && !!spanOf(report) && rows.some((r) => r.before);
/** How one row compares with itself a period earlier. */
export function rowChange(report: UsageReport, row: Row): Change {
  const span = spanOf(report);
  const now = { requests: row.requests, reported: row.reported ?? 0, tokens: row.tokens ?? 0 };
  return (
    (span && row.before && compare(now, row.before, previousWords(span), row.unsure)) || {
      ...NONE,
      text: 'No change known'
    }
  );
}

/** When the earlier period was. One that stops partway through its last day says at what time. */
export function earlierWhen(report: Pick<UsageReport, 'period' | 'comparison'>, now = new Date()) {
  const c = report.comparison;
  if (!c) return;
  if (report.period === '24h')
    return dateWords(new Date(c.from), now) + ' to ' + dateWords(new Date(c.until), now);
  // `until` is not included, so a whole last day ends at the next midnight.
  const first = dayOf(c.from);
  const last = dayOf(Math.max(c.from, c.until - 1));
  const whole = +startOfDay(addDays(last, 1)) === c.until;
  const end = dateWords(last, now);
  const stop = clock(new Date(c.until));
  if (first === last) return whole ? end : end + ' until ' + stop;
  return dateWords(first, now) + ' to ' + (whole ? end : stop + ' on ' + end);
}
/** The earlier total and its days, so the change can be checked. Only when it is known in full. */
export function earlierNote(report: UsageReport, view: UsageView) {
  const before = view.previous;
  if (!before || !report.comparison?.complete || !change(report, view)) return;
  const when = earlierWhen(report);
  const unsure = agentUnsure(report, view).before;
  if (!before.requests) return unsure ? undefined : `No requests then (${when})`;
  const counted =
    before.reported < before.requests
      ? `, ${before.reported.toLocaleString()} of ${before.requests.toLocaleString()} requests counted`
      : '';
  return before.reported
    ? `${unsure ? 'At least ' : ''}${before.tokens.toLocaleString()} tokens then (${when})${counted}`
    : `${when}${counted}`;
}

/** A round top for the chart, in four equal steps. */
export function scale(max: number) {
  const quarter = Math.max(1, max / 4);
  const unit = 10 ** Math.floor(Math.log10(quarter));
  return 4 * Math.ceil((Math.ceil((quarter / unit) * 2) * unit) / 2);
}

/** Each bucket with what every provider used in it. The providers keep one order throughout. */
export function stacks(report: UsageReport, view: UsageView) {
  const views = (view.name === ALL ? report.views.slice(1) : [view]).filter((v) => v.totals.tokens);
  return {
    providers: views.map((v) => v.name),
    buckets: view.buckets.map((bucket, i) => ({
      ...bucket,
      parts: views.map((v) => ({ name: v.name, tokens: v.buckets[i]?.tokens ?? 0 }))
    }))
  };
}

const STYLE: Record<string, { mark?: ProviderMarkId; color: string }> = {
  [AI_NAME.claude]: { mark: 'claude', color: 'var(--color-provider-claude)' },
  [AI_NAME.codex]: { mark: 'codex', color: 'var(--color-provider-codex)' },
  [AI_NAME.grok]: { mark: 'grok', color: 'var(--color-content-muted)' },
  [AI_NAME.agy]: { mark: 'agy', color: 'var(--color-band-1)' },
  [UNKNOWN_ACP]: { color: 'var(--color-border-strong)' },
  [AI_NAME.lmstudio]: { mark: 'lmstudio', color: 'var(--color-band-2)' },
  [AI_NAME.ollama]: { mark: 'ollama', color: 'var(--color-band-3)' }
};
// ACP agents have no colour of their own. They get these, in the order of ACP_PRESET_UI.
// Mixed so none looks like another, or like an AI above, in light or dark.
const mix = (token: string, share: number, other: string) =>
  `color-mix(in oklab, var(--color-${token}) ${share}%, var(--color-${other}))`;
const SHADES = [
  'var(--color-status-success)',
  mix('band-3', 70, 'surface-card'),
  mix('accent', 60, 'content-primary'),
  mix('status-caution', 70, 'surface-card'),
  mix('accent', 70, 'surface-card'),
  mix('accent', 70, 'band-3'),
  mix('status-success', 60, 'content-primary'),
  mix('status-success', 70, 'surface-card'),
  mix('band-1', 40, 'content-primary'),
  mix('band-2', 60, 'content-primary'),
  mix('status-success', 60, 'provider-claude'),
  mix('band-3', 50, 'content-muted')
];
/** The name is unique in a report. One that is not built in is an ACP agent's, with no set colour. */
export const providerStyle = (name: string): { mark?: ProviderMarkId; color?: string } =>
  Object.hasOwn(STYLE, name) ? STYLE[name] : { mark: acpMark(name) };

/**
 * A colour for every provider in the chart. A preset always keeps its own shade. A custom agent
 * starts from one its name picks and takes the next that is free, so two share a shade only when
 * there are more agents than shades. Made from the whole report, so narrowing the page to one
 * provider never changes its colour.
 */
export function chartColors(report: UsageReport): Map<string, string> {
  const colors = new Map<string, string>();
  const uses = SHADES.map(() => 0);
  const custom: string[] = [];
  for (const { name, totals } of report.views.slice(1)) {
    if (!totals.tokens) continue;
    const set = providerStyle(name).color;
    const preset = ACP_PRESET_UI.findIndex((p) => p.label === name || p.label + ' ACP' === name);
    if (set) colors.set(name, set);
    else if (preset < 0) custom.push(name);
    else {
      const at = preset % SHADES.length;
      uses[at]++;
      colors.set(name, SHADES[at]);
    }
  }
  // Sorted by code unit, so the same agents get the same colours whatever order they came in.
  for (const name of custom.sort()) {
    let at = 0;
    for (const c of name) at = (at * 31 + c.codePointAt(0)!) % 9973;
    at %= SHADES.length;
    const least = Math.min(...uses);
    while (uses[at] > least) at = (at + 1) % SHADES.length;
    uses[at]++;
    colors.set(name, SHADES[at]);
  }
  return colors;
}
