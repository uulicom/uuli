import { AI_NAME as providers } from '../../chats/progress.ts';
import { addDays, dayOf, HOUR_MS, startOfDay } from '@uuli/contract';
import { memory } from '@uuli/memory';
import type { AiPurpose } from './purposes.ts';

const features = {
  chat: 'Chats',
  'commit-message': 'Commit messages',
  'web-search': 'Web searches',
  reveal: 'Reveal',
  buckets: 'Organizing topics',
  panel: 'Quick questions',
  look: 'Window questions',
  make: 'Make something',
  mirror: 'The Mirror',
  ideas: 'Suggestions',
  change: 'Task changes',
  sort: 'Sorting messages',
  read: 'Understanding tasks',
  ready: 'Preparing replies and plans',
  guide: 'Learning your writing style',
  'guide-fix': 'Updating your writing style',
  'dev-judge': 'Developer tests',
  reply: 'Drafting replies',
  'reply-check': 'Checking commitments'
} satisfies Record<AiPurpose | 'reply' | 'reply-check', string>;

export type Period = '24h' | '7d' | '30d';
type UsageRow = {
  at: Date;
  provider: keyof typeof providers;
  purpose: keyof typeof features;
  model: string | null;
  ok: boolean;
  tokens: number | null;
  input: number | null;
  output: number | null;
};

function counts() {
  return {
    requests: 0,
    reported: 0,
    failedWithoutCount: 0,
    tokens: 0,
    input: 0,
    output: 0,
    inputReports: 0,
    outputReports: 0,
    unsplit: 0
  };
}
type Counts = ReturnType<typeof counts>;

function add(group: Counts, row: UsageRow) {
  group.requests++;
  // A failed call can still have usage. Only classify missing counts by outcome.
  if (row.tokens === null) {
    if (!row.ok) group.failedWithoutCount++;
    return;
  }
  group.reported++;
  group.tokens += row.tokens;
  if (row.input !== null) {
    group.input += row.input;
    group.inputReports++;
  }
  if (row.output !== null) {
    group.output += row.output;
    group.outputReports++;
  }
  group.unsplit += row.tokens - (row.input ?? 0) - (row.output ?? 0);
}

// Exactly 24 elapsed hours, or calendar days including today in the Mac's zone.
// A day may be shorter or longer than 24 hours when the clocks change.
export function bucketStarts(period: Period, now: Date) {
  const n = period === '24h' ? 24 : period === '7d' ? 7 : 30;
  const today = dayOf(now);
  return Array.from({ length: n }, (_, i) =>
    period === '24h' ? +now - (n - i) * HOUR_MS : +startOfDay(addDays(today, 1 - n + i))
  );
}

function summarize(rows: UsageRow[], starts: number[]) {
  const buckets = starts.map((at) => ({ at, ...counts() }));
  const totals = counts();
  const activities = new Map<string, Counts>();
  const largest: {
    at: number;
    feature: string;
    provider: string;
    model: string | null;
    tokens: number;
    input: number | null;
    output: number | null;
  }[] = [];
  for (const row of rows) {
    const bucket = buckets.findLast((b) => b.at <= +row.at);
    if (!bucket) continue;
    const feature = features[row.purpose];
    const group = activities.get(feature) ?? counts();
    activities.set(feature, group);
    for (const scope of [group, totals, bucket]) add(scope, row);
    if (
      row.tokens !== null &&
      row.tokens > 0 &&
      (largest.length < 5 || row.tokens > largest[4].tokens)
    ) {
      largest.push({
        at: +row.at,
        feature,
        provider: providers[row.provider],
        model: row.model,
        tokens: row.tokens,
        input: row.input,
        output: row.output
      });
      largest.sort((a, b) => b.tokens - a.tokens || b.at - a.at);
      if (largest.length > 5) largest.pop();
    }
  }
  return {
    totals,
    buckets,
    largest,
    features: [...activities]
      .map(([name, c]) => ({ name, ...c }))
      .sort((a, b) => b.tokens - a.tokens || b.requests - a.requests)
  };
}

export async function tokenReport(period: Period, now = new Date()) {
  const starts = bucketStarts(period, now);
  // Exclude MCP, local tools, voice, installs and sign-ins even when they name the same provider.
  const mem = await memory();
  const { rows } = await mem.db.query<UsageRow>(
    `select at, purpose, to_ai as provider, model, ok, tokens, input_tokens as input, output_tokens as output
       from egress
      where at >= $1 and at <= $2 and ok is not null
        and to_ai = any($3::text[]) and purpose = any($4::text[])
      order by at desc, seq desc`,
    [
      new Date(starts[0]).toISOString(),
      now.toISOString(),
      Object.keys(providers),
      Object.keys(features)
    ]
  );
  const views = [{ name: 'All providers', ...summarize(rows, starts) }];
  for (const [id, name] of Object.entries(providers)) {
    const group = rows.filter((r) => r.provider === id);
    views.push({ name, ...summarize(group, starts) });
  }
  return { period, until: +now, views };
}
export type TokenReport = Awaited<ReturnType<typeof tokenReport>>;
