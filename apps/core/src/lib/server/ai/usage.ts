import { starterFaces, starterNames } from '../workflows/builtins.ts';
import { AI_NAME as providers } from '../../chats/progress.ts';
import { measure } from '../../usage/efficiency.ts';
import { addDays, dayBounds, dayOf, HOUR_MS, startOfDay } from '@uuli/contract';
import { EGRESS_KEEP_DAYS, memory } from '@uuli/memory';
import { dayCount, spanDays, type Span } from '../../usage/span.ts';
import { INTEGRATION, UNKNOWN_ACP } from '../../usage/report.ts';
import { acpNames, type AcpNames } from './acp/attribution.ts';
import type { AiPurpose } from './purposes.ts';

export const features = {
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

type UsageRow = {
  workflow_id?: string | null;
  stage_id?: string | null;
  agent_id?: string | null;
  folder_id?: string | null;
  folder?: string | null;
  workflow: string | null;
  run: string | null;
  stage: string | null;
  task: string | null;
  agent: string | null;
  face?: { id: string; name: string; icon: string; role: string; removed: boolean } | null;
  attempt: number | null;
  cached: number | null;
  written: number | null;
  ms: number | null;
  at: Date;
  provider: keyof typeof providers;
  /** ACP only: the connection's local id and the kind of agent, when it was recorded. */
  profile?: string | null;
  acp?: string | null;
  /** The provider as shown. Each ACP agent has its own, and no two share one. */
  who: string;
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
    // Already inside input. Never add them to tokens. No reports means unknown, not zero.
    cacheRead: 0,
    cacheWrite: 0,
    cacheReadReports: 0,
    cacheWriteReports: 0,
    unsplit: 0
  };
}
export type Counts = ReturnType<typeof counts>;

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
  if (row.cached !== null) {
    group.cacheRead += row.cached;
    group.cacheReadReports++;
  }
  if (row.written !== null) {
    group.cacheWrite += row.written;
    group.cacheWriteReports++;
  }
  group.unsplit += row.tokens - (row.input ?? 0) - (row.output ?? 0);
}

// Exactly 24 elapsed hours, or calendar days in the Mac's zone. A day may be shorter or longer than
// 24 hours when the clocks change. A single chosen day is split into its own hours, 23 to 25 of
// them, and today's stop at now.
export function bucketStarts(span: Span, now: Date) {
  const days = spanDays(span, now);
  if (!days) return Array.from({ length: 24 }, (_, i) => +now - (24 - i) * HOUR_MS);
  if (days.from !== days.to)
    return Array.from({ length: dayCount(days) }, (_, i) => +startOfDay(addDays(days.from, i)));
  const starts: number[] = [];
  const end = spanEnd(span, now);
  for (let at = +dayBounds(days.from).from; at < end; at += HOUR_MS) starts.push(at);
  return starts;
}

// The first instant after the span. One that reaches today ends now, with this millisecond included.
export function spanEnd(span: Span, now: Date) {
  const days = spanDays(span, now);
  const live = +now + 1;
  return days ? Math.min(live, +dayBounds(days.to).to) : live;
}

// The same stretch one period earlier: the 24 hours before, or the calendar days before. When the
// span reaches today, the earlier one stops at this time of day, so a part day is compared with a
// part day. `until` is not included.
export function previousRange(span: Span, now: Date) {
  const [start] = bucketStarts(span, now);
  const days = spanDays(span, now);
  if (!days) return { from: start - 24 * HOUR_MS, until: start };
  const n = dayCount(days);
  const from = +startOfDay(addDays(days.from, -n));
  if (days.to !== dayOf(now)) return { from, until: start };
  const until = new Date(now);
  until.setDate(until.getDate() - n);
  return { from, until: +until };
}

// The ledger deletes older rows as it writes. Until then they may still be there, and no read shows
// them. Calendar days on this clock, as the ledger counts them.
export function keptSince(now: Date) {
  const at = new Date(now);
  at.setDate(at.getDate() - EGRESS_KEEP_DAYS);
  return +at;
}

type Group = Counts & Pick<UsageRow, 'who' | 'purpose' | 'model'> & { current: boolean };

/** The provider as shown. Each ACP agent has its own name. */
export const whoOf = (row: Pick<UsageRow, 'provider' | 'profile' | 'acp'>, names: AcpNames) =>
  row.provider === 'acp' ? names(row.acp, row.profile) : providers[row.provider];

// Only ACP rows need the connection, so other profiles never leave the query.
export const ACP_COLUMNS = `case when to_ai='acp' then profile end as profile, acp_agent as acp`;

// Counts for this period and the one before, added up by the database. Each request is one row.
async function grouped(span: Span, now: Date, names: AcpNames) {
  const range = previousRange(span, now);
  const limit = keptSince(now);
  const mem = await memory();
  const sum = (column: string) =>
    `coalesce(sum(${column}) filter (where tokens is not null),0)::float8`;
  const reports = (column: string) => `(count(${column}) filter (where tokens is not null))::int`;
  const { rows: found } = await mem.db.query<Omit<Group, 'who'> & Omit<UsageRow, 'who'>>(
    `select at >= $3 as current, to_ai as provider, ${ACP_COLUMNS}, purpose, model,
       count(*)::int as requests, count(tokens)::int as reported,
       (count(*) filter (where tokens is null and not ok))::int as "failedWithoutCount",
       ${sum('tokens')} as tokens,
       ${sum('input_tokens')} as input, ${reports('input_tokens')} as "inputReports",
       ${sum('output_tokens')} as output, ${reports('output_tokens')} as "outputReports",
       ${sum('cache_read_tokens')} as "cacheRead",
       ${reports('cache_read_tokens')} as "cacheReadReports",
       ${sum('cache_write_tokens')} as "cacheWrite",
       ${reports('cache_write_tokens')} as "cacheWriteReports",
       ${sum('tokens-coalesce(input_tokens,0)-coalesce(output_tokens,0)')} as unsplit
     from egress
     where ((at >= $1 and at < $2) or (at >= $3 and at < $4)) and at >= $7 and ok is not null
       and to_ai = any($5::text[]) and purpose = any($6::text[])
     group by 1, 2, 3, 4, 5, 6`,
    [
      new Date(range.from).toISOString(),
      new Date(range.until).toISOString(),
      new Date(bucketStarts(span, now)[0]).toISOString(),
      new Date(spanEnd(span, now)).toISOString(),
      Object.keys(providers),
      Object.keys(features),
      new Date(limit).toISOString()
    ]
  );
  const rows: Group[] = found.map(({ provider, profile, acp, ...group }) => ({
    ...group,
    who: whoOf({ provider, profile, acp }, names)
  }));
  // Old rows are pruned and a new ledger starts empty. Without a row from before the earlier
  // period, its total may be short, so no change can be claimed.
  const { rows: ledger } = await mem.db.query<{ kept: boolean; first: Date | null }>(
    `select exists(select 1 from egress where at <= $1) as kept,
       (select min(at) from egress where at >= $2) as first`,
    [new Date(range.from).toISOString(), new Date(limit).toISOString()]
  );
  const [{ kept, first }] = ledger;
  return {
    now: rows.filter((r) => r.current),
    before: rows.filter((r) => !r.current),
    comparison: { ...range, complete: kept && range.from >= limit },
    // What the ledger can answer for: nothing before `limit`, and nothing known before `first`.
    coverage: { limit, first: first && +first }
  };
}

const fields = Object.keys(counts()) as (keyof Counts)[];
function total(groups: Counts[]) {
  const sum = counts();
  for (const group of groups) for (const field of fields) sum[field] += group[field];
  return sum;
}

const modelKey = (r: Pick<UsageRow, 'who' | 'model'>) => JSON.stringify([r.who, r.model]);
const byTokens = (a: Counts, b: Counts) => b.tokens - a.tokens || b.requests - a.requests;

// One entry for each provider and model used in this period or the one before, so both periods add
// up to their totals. A null model was not recorded.
function byModel(rows: Group[], before: Group[]) {
  return [...Map.groupBy([...rows, ...before], modelKey).values()]
    .map((lines) => ({
      provider: lines[0].who,
      model: lines[0].model,
      ...total(lines.filter((r) => r.current)),
      previous: total(lines.filter((r) => !r.current))
    }))
    .sort(byTokens);
}

function summarize(rows: UsageRow[], starts: number[], current: Group[], before: Group[]) {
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
        provider: row.who,
        model: row.model,
        tokens: row.tokens,
        input: row.input,
        output: row.output
      });
      largest.sort((a, b) => b.tokens - a.tokens || b.at - a.at);
      if (largest.length > 5) largest.pop();
    }
  }
  // A feature used only in the earlier period stays listed, with no requests now.
  for (const { purpose } of before)
    if (!activities.has(features[purpose])) activities.set(features[purpose], counts());
  return {
    totals,
    previous: total(before),
    buckets,
    largest,
    models: byModel(current, before),
    features: [...activities]
      .map(([name, c]) => ({
        name,
        ...c,
        previous: total(before.filter((r) => features[r.purpose] === name))
      }))
      .sort(byTokens)
  };
}

export function byWorkflow(rows: UsageRow[]) {
  const starters = starterNames();
  const faces = new Map(
    starterFaces().map((face) => [
      face.id,
      { ...face, role: starters.find((a) => a.id === face.id)?.role ?? 'Agent', removed: false }
    ])
  );
  const relevant = rows
    .filter((r) => r.run)
    .map((row) => {
      // Inline IDs are positional within one roster. Across runs a different
      // provider can occupy the same slot.
      if (row.agent_id?.startsWith('inline-')) {
        // Uuli's own step keeps its id, so no agent's name can join it.
        if (row.agent_id === 'inline-integration') return { ...row, agent: INTEGRATION };
        return { ...row, agent: row.who, agent_id: 'inline-agent-' + row.who };
      }
      const starter = row.agent_id && !row.face && faces.get(row.agent_id);
      return starter ? { ...row, face: starter, agent: starter.name } : row;
    });
  function group(identity: (r: UsageRow) => unknown, label: (r: UsageRow) => string) {
    const data = new Map<string, UsageRow[]>();
    for (const r of relevant) {
      const name = JSON.stringify(identity(r));
      const g = data.get(name) ?? [];
      g.push(r);
      data.set(name, g);
    }
    return [...data]
      .map(([key, lines]) => {
        const name = label(lines[0]);
        const sum = (read: (row: UsageRow) => number | null) =>
          lines.reduce((s, x) => s + (read(x) ?? 0), 0);
        // Counted as the totals are, so totals minus these groups is what ran outside them.
        const counted = counts();
        for (const line of lines) add(counted, line);
        const rework = sum((r) => ((r.attempt ?? 1) > 1 ? r.tokens : 0));
        const runs = new Set(lines.map((r) => r.run)).size;
        const tasks = new Set(lines.map((r) => r.task).filter(Boolean)).size;
        const stages = new Map<string, number>();
        for (const r of lines) {
          const step = JSON.stringify([r.workflow_id ?? r.workflow, r.stage_id ?? r.stage]);
          stages.set(step, (stages.get(step) ?? 0) + (r.tokens ?? 0));
        }
        const top = [...stages].sort((a, b) => b[1] - a[1])[0]?.[0];
        return {
          name,
          key,
          face: lines[0].face,
          ...counted,
          efficiency: measure(lines),
          rework,
          runs,
          tasks,
          taskTokens: sum((r) => (r.task ? r.tokens : 0)),
          models: [
            ...new Set(
              lines.map((r) =>
                [r.provider === 'acp' ? r.who : r.provider, r.model].filter(Boolean).join(' · ')
              )
            )
          ],
          duration: sum((r) => r.ms),
          reworkMs: sum((r) => ((r.attempt ?? 1) > 1 ? r.ms : 0)),
          top:
            lines.find(
              (r) => JSON.stringify([r.workflow_id ?? r.workflow, r.stage_id ?? r.stage]) === top
            )?.stage ?? 'Orchestrator'
        };
      })
      .sort((a, b) => b.tokens - a.tokens);
  }
  return {
    'By Workflow': group(
      (r) => [r.workflow_id ?? r.workflow],
      (r) => r.workflow ?? 'Handoffs'
    ),
    'By Folder': group(
      (r) => [r.folder_id],
      (r) => r.folder ?? 'No folder'
    ),
    'By Stage / Step': group(
      (r) => [r.workflow_id ?? r.workflow, r.stage_id ?? r.stage, r.attempt ?? 1],
      (r) =>
        [
          r.workflow ?? 'Handoffs',
          r.stage ?? 'Orchestrator',
          (r.attempt ?? 1) > 1 ? 'Rework ' + r.attempt : 'Initial'
        ].join(' · ')
    ),
    'By Agent': group(
      (r) => [r.agent_id ?? r.agent, !r.agent && !!r.task],
      (r) => r.agent ?? (r.task ? 'Ad hoc' : 'Orchestrator')
    )
  };
}

// How a report names its span. The days are this Mac's, so the page never works them out again.
export const named = (span: Span, now: Date) => ({
  period: typeof span === 'string' ? span : ('custom' as const),
  days: spanDays(span, now),
  until: Math.min(+now, spanEnd(span, now))
});

export async function tokenReport(span: Span, now = new Date()) {
  const starts = bucketStarts(span, now);
  // Exclude MCP, local tools, voice, installs and sign-ins even when they name the same provider.
  const mem = await memory();
  const names = await acpNames();
  const { rows: found } = await mem.db.query<Omit<UsageRow, 'who'>>(
    `select at, purpose, to_ai as provider, ${ACP_COLUMNS}, model, ok, tokens, input_tokens as input, output_tokens as output
       ,r.folder_id,f.name as folder,e.workflow_id,e.stage_id,e.agent_id,e.run_id as run,e.task_id as task,e.stage_attempt as attempt,e.ms,
        e.cache_read_tokens as cached,e.cache_write_tokens as written,
        case when a.id is not null then jsonb_build_object('id',a.id,'name',a.name,'icon',a.icon,'role',coalesce(nullif(a.summary,''),a.role),'removed',a.deleted_at is not null)
          when step.guest is not null then jsonb_build_object('id',e.agent_id,'name',step.guest->>'name','icon',step.guest->>'icon','role','Temporary agent','removed',false) end as face,
        coalesce(w.name,e.workflow_id) as workflow,coalesce(a.name,step.guest->>'name',case e.agent_id when 'builtin-pm' then 'Product Manager' when 'builtin-architect' then 'Architect' when 'builtin-builder' then 'Builder' when 'builtin-reviewer' then 'Reviewer' else e.agent_id end) as agent,
        coalesce(step.name,e.stage_id) as stage
       from egress e left join agents a on a.id=e.agent_id left join workflows w on w.id=e.workflow_id
       left join workflow_runs r on r.id=e.run_id left join chat_folders f on f.id=r.folder_id
       left join lateral (select s->>'name' as name,
         case when s->'workers'->0->>'id'=e.agent_id and e.agent_id like 'standin-%'
           then s->'workers'->0->'standIn' end as guest
         from jsonb_array_elements(r.stages) s where s->>'id'=e.stage_id limit 1) step on true
      where at >= $1 and at < $2 and ok is not null
        and to_ai = any($3::text[]) and purpose = any($4::text[])
      order by at desc, seq desc`,
    [
      new Date(Math.max(starts[0], keptSince(now))).toISOString(),
      new Date(spanEnd(span, now)).toISOString(),
      Object.keys(providers),
      Object.keys(features)
    ]
  );
  const rows = found.map((row): UsageRow => ({ ...row, who: whoOf(row, names) }));
  const { before, comparison, coverage } = await grouped(span, now, names);
  // From the rows above, so a request that ends between the two reads cannot make models and
  // totals disagree.
  const current = rows.map((row) => {
    const { who, purpose, model } = row;
    const group: Group = { ...counts(), who, purpose, model, current: true };
    add(group, row);
    return group;
  });
  const views = [{ name: 'All providers', ...summarize(rows, starts, current, before) }];
  // Every request has one name, so the views after the first add up to it.
  const agents = [...rows, ...before].map((r) => r.who);
  const shown = new Set([
    ...Object.entries(providers).map(([id, name]) => (id === 'acp' ? UNKNOWN_ACP : name)),
    ...agents.sort((a, b) => a.localeCompare(b))
  ]);
  for (const name of shown) {
    const own = (r: { who: string }) => r.who === name;
    views.push({
      name,
      ...summarize(rows.filter(own), starts, current.filter(own), before.filter(own))
    });
  }
  return { ...named(span, now), comparison, coverage, views, workflowUsage: byWorkflow(rows) };
}
export type TokenReport = Awaited<ReturnType<typeof tokenReport>>;

// The same totals as the report, without reading each request.
export async function tokenSummary(span: Span, now = new Date()) {
  const { now: current, before, comparison, coverage } = await grouped(span, now, await acpNames());
  return {
    ...named(span, now),
    comparison,
    coverage,
    totals: total(current),
    previous: total(before),
    models: byModel(current, before)
      .filter((m) => m.requests)
      .slice(0, 3)
  };
}
