import { starterFaces, starterNames } from '../workflows/builtins.ts';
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
        const agent = row.agent_id === 'inline-integration' ? 'Uuli' : providers[row.provider];
        return { ...row, agent, agent_id: 'inline-' + agent };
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
        const tokens = sum((r) => r.tokens);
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
          tokens,
          rework,
          runs,
          tasks,
          taskTokens: sum((r) => (r.task ? r.tokens : 0)),
          requests: lines.length,
          models: [...new Set(lines.map((r) => [r.provider, r.model].filter(Boolean).join(' · ')))],
          input: sum((r) => r.input),
          output: sum((r) => r.output),
          cacheRead: sum((r) => r.cached),
          cacheWrite: sum((r) => r.written),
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

export async function tokenReport(period: Period, now = new Date()) {
  const starts = bucketStarts(period, now);
  // Exclude MCP, local tools, voice, installs and sign-ins even when they name the same provider.
  const mem = await memory();
  const { rows } = await mem.db.query<UsageRow>(
    `select at, purpose, to_ai as provider, model, ok, tokens, input_tokens as input, output_tokens as output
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
  return { period, until: +now, views, workflowUsage: byWorkflow(rows) };
}
export type TokenReport = Awaited<ReturnType<typeof tokenReport>>;
