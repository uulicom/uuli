// What the Usage page reads from /api/usage, and the rows it makes from it. Pure: no fetch, no DOM.
// Fields marked optional can be missing from a report. The page then says so and never shows a zero.
import { dateWords, dayOf } from '@uuli/contract';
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
type Named = Counts & { name: string };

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
  models?: (Counts & { provider: string; model: string | null })[];
  /** The same length of time, just before this one. */
  previous?: Pick<Counts, 'tokens' | 'requests' | 'reported'> | null;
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
  return {
    key,
    name,
    requests: c.requests,
    reported: c.reported,
    tokens: c.reported ? c.tokens : null,
    input: known(c.input, c.inputReports),
    output: known(c.output, c.outputReports),
    cacheRead: known(c.cacheRead, c.cacheReadReports),
    cacheWrite: known(c.cacheWrite, c.cacheWriteReports),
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
        .filter((v) => v.totals.requests)
        .map((v) => countsRow(v.name, v.name, v.totals, { provider: v.name }))
    };
  }
  if (lens === 'Features') return { rows: view.features.map((f) => countsRow(f.name, f.name, f)) };
  if (lens === 'Models')
    return view.models
      ? {
          rows: view.models.map((m) =>
            countsRow(JSON.stringify([m.provider, m.model]), m.model ?? 'Model not recorded', m, {
              provider: m.provider,
              note: m.provider
            })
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
export function coverageNote(report: Pick<UsageReport, 'coverage' | 'views'>) {
  const start = report.views[0]?.buckets[0]?.at;
  const c = report.coverage;
  if (start === undefined || !c) return;
  if (start < c.limit)
    return `Uuli keeps ${KEEP_DAYS} days of requests. Usage before ${dateWords(new Date(c.limit))} is no longer here.`;
  if (c.first !== null && dayOf(c.first) > dayOf(start))
    return `The oldest request Uuli has kept is from ${dateWords(dayOf(c.first))}. Usage before then is unknown.`;
}

/** How this period compares with the one before it. Nothing when the report has no earlier period. */
export function change(report: UsageReport, view: UsageView) {
  const before = view.previous;
  if (!before || !view.totals.reported) return;
  const span = spanOf(report);
  if (!span) return;
  const than = previousWords(span);
  const { comparison, coverage } = report;
  if (comparison && coverage && comparison.from < coverage.limit)
    return {
      way: 'none',
      text: `Uuli keeps ${KEEP_DAYS} days, so it can’t compare with ${than}`
    } as const;
  // The ledger starts partway through, so the earlier total may be short. Claim no change.
  if (comparison && !comparison.complete)
    return { way: 'none', text: 'Not enough history to compare with ' + than } as const;
  if (!before.reported) return { way: 'none', text: 'No counts from ' + than } as const;
  const diff = view.totals.tokens - before.tokens;
  if (!diff) return { way: 'same', text: 'Same as ' + than } as const;
  const way = diff > 0 ? 'up' : 'down';
  if (!before.tokens) return { way, text: 'Up from 0 in ' + than } as const;
  const size = formatShare(Math.abs(diff), before.tokens);
  return { way, text: (diff > 0 ? 'Up ' : 'Down ') + size + ' from ' + than } as const;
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
