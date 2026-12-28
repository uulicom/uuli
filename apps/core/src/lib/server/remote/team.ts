import { memory } from '@uuli/memory';
import { revision, type TeamChat, type TeamStep, type Result } from '@uuli/remote-protocol';
import { AI_NAME } from '../../chats/progress.ts';
import { permitAsks } from '../ai/permits.ts';
import { watchAnswer } from '../chats.ts';
import { starterName } from '../workflows/sidebar.ts';

type Visible = (ids: string[]) => Promise<Set<string>>;
type Run = TeamChat['run'];
type Family = Pick<Run, 'runId' | 'parentChatId'> & { children: string[] };
type Row = Omit<Run, 'agent'> &
  Family & {
    name?: string;
    cli?: keyof typeof AI_NAME;
  };

// A receipt or a peer message can quote any participant. Check the entire family.
const family = `r.id as "runId", p.id as "parentChatId",
  array(select distinct child_chat_id from workflow_tasks where run_id=r.id and child_chat_id is not null) as children`;
const linked = `p.archived_at is null and p.folder_id is not distinct from r.folder_id
  and not exists (select 1 from workflow_tasks x join chats c on c.id=x.child_chat_id
    where x.run_id=r.id and (c.archived_at is not null or c.context is distinct from 'handoff:'||p.id
      or c.folder_id is distinct from r.folder_id))`;

async function visibleTeams<T extends Family>(rows: T[], visible: Visible) {
  if (!rows.length) return [];
  const allowed = await visible([...new Set(rows.flatMap((r) => [r.parentChatId, ...r.children]))]);
  return rows.filter(
    (r) => allowed.has(r.parentChatId) && r.children.every((id) => allowed.has(id))
  );
}

function identity({ agentId, name, cli, stage }: Pick<Row, 'agentId' | 'name' | 'cli' | 'stage'>) {
  return {
    agentId: agentId && !agentId.startsWith('inline-') ? agentId : undefined,
    agent: name || starterName(agentId) || (cli && AI_NAME[cli]) || stage || 'Worker'
  };
}

async function activity(visible: Visible, runId?: string) {
  const { db } = await memory();
  const pending = [...new Set(permitAsks().map((p) => p.chat))];
  const { rows } = await db.query<Row>(
    `
    select ${family}, left(r.title,180) as title,
      r.status, t.n::int as step, jsonb_array_length(r.stages) as total,
      left(t.label,160) as stage,
      floor(extract(epoch from r.created_at)*1000)::float8 as started,
      case when r.status in ('completed','failed','cancelled') then floor(extract(epoch from r.updated_at)*1000)::float8 end as finished,
      coalesce(t.child_chat_id,p.id) as "chatId",t.agent_id as "agentId",t.status as "taskStatus",
      left(a.name,100) as name,t.target->>'cli' as cli
    from workflow_runs r join chats p on p.id=r.parent_chat_id
    join lateral (
      select x.child_chat_id,x.agent_id,x.status,x.target,s.n,s.stage->>'name' as label,
        (x.child_chat_id=any($2::text[]) and r.status not in ('completed','cancelled','failed')) as pending
      from workflow_tasks x join jsonb_array_elements(r.stages) with ordinality s(stage,n)
        on s.stage->>'id'=x.stage_id
      where x.run_id=r.id and (s.n=r.current_stage_index+1 or
        (x.child_chat_id=any($2::text[]) and r.status not in ('completed','cancelled','failed')))
      order by pending desc nulls last, x.stage_attempt desc,(x.status='waiting_user') desc,
        (x.status='running') desc,x.created_at desc,x.id limit 1) t on true
    left join agents a on a.id=t.agent_id
    where ($1::text is null or r.id=$1) and ${linked}
      and ($1 is not null or r.status not in ('completed','failed','cancelled') or
        r.id in (select id from workflow_runs where status in ('completed','failed','cancelled')
          order by updated_at desc,id limit 200))
    order by (r.status in ('completed','failed','cancelled')),
      (t.pending is true or t.status='waiting_user' or r.status in ('waiting_gate','needs_user','waiting_alignment')) desc,
      r.updated_at desc,r.id limit 100`,
    [runId ?? null, pending]
  );
  const shown = await visibleTeams(rows, visible);
  return shown.map(({ children, name, cli, agentId, finished, ...row }) => ({
    ...row,
    ...identity({ name, cli, agentId, stage: row.stage }),
    finished: finished ?? undefined,
    status: row.status.replaceAll('_', ' '),
    taskStatus:
      !finished && row.chatId !== row.parentChatId && pending.includes(row.chatId)
        ? 'waiting_user'
        : row.taskStatus
  }));
}

export async function relatedTeam(visible: Visible, chatId: string) {
  const { db } = await memory();
  // Both lookups are indexed. An ordinary chat should never load the activity board.
  const { rows } = await db.query<Family>(
    `
    select ${family} from workflow_runs r join chats p on p.id=r.parent_chat_id
    where r.id in (select id from workflow_runs where parent_chat_id=$1
      union select run_id from workflow_tasks where child_chat_id=$1)
    and ${linked}
    order by (r.status in ('completed','failed','cancelled')),r.updated_at desc,r.id limit 50`,
    [chatId]
  );
  return (await visibleTeams(rows, visible))[0]?.runId;
}

function progress(chat: string) {
  let text: string | undefined;
  const stop = watchAnswer(chat, (view) => {
    text = view?.updates?.at(-1)?.text.slice(0, 1600);
  });
  stop?.();
  return text;
}

export async function teamActivity(
  visible: Visible,
  known?: string,
  runId?: string
): Promise<Result> {
  const list = await activity(visible, runId);
  if (!runId) {
    const runs: Run[] = [];
    let size = 0;
    for (const run of list.slice(0, 50)) {
      size += Buffer.byteLength(JSON.stringify(run)) * 2 + 64;
      if (size > 108 * 1024) break;
      runs.push(run);
    }
    const runsRevision = revision(runs);
    return known === runsRevision
      ? { runsRevision }
      : { runs, runsRevision, workflows: runs.map((r) => r.title + ' · ' + r.status) };
  }
  const [run] = list;
  if (!run) return {};
  const { db } = await memory();
  const tasks = await db.query<TeamStep & { name?: string; cli?: keyof typeof AI_NAME }>(
    `
    select t.id as "taskId", left(s->>'name',160) as stage, t.agent_id as "agentId",left(a.name,100) as name,
      t.target->>'cli' as cli, t.status,t.stage_attempt as attempt,t.child_chat_id as "chatId",
      left(t.receipt->>'summary',2000) as summary,
      case when jsonb_typeof(t.receipt->'changedFiles')='array' then jsonb_array_length(t.receipt->'changedFiles') end as files,
      floor(extract(epoch from coalesce(t.started_at,t.created_at))*1000)::float8 as started,
      floor(extract(epoch from t.finished_at)*1000)::float8 as finished
    from workflow_tasks t join workflow_runs r on r.id=t.run_id
    join jsonb_array_elements(r.stages) with ordinality parts(s,n) on s->>'id'=t.stage_id
    left join agents a on a.id=t.agent_id where t.run_id=$1
    order by t.created_at desc,n desc,t.stage_attempt desc,t.id desc limit 101`,
    [runId]
  );
  const events = await db.query<TeamChat['messages'][number]>(
    `
    select left(coalesce(f->'item'->>'title',f->>'name'),120) as "from",
      left(coalesce(d->'item'->>'title',d->>'name'),120) as "to",left(e.payload->>'text',2000) as text,
      floor(extract(epoch from e.created_at)*1000)::float8 as at
    from workflow_events e join workflow_runs r on r.id=e.run_id
    join lateral jsonb_array_elements(r.stages) f on f->>'id'=e.payload->>'from'
    join lateral jsonb_array_elements(r.stages) d on d->>'id'=e.payload->>'to'
    where e.run_id=$1 and e.kind='team_message' order by e.created_at desc,e.id desc limit 101`,
    [runId]
  );
  // A worker can move or become private between the metadata and detail reads.
  const { rows } = await db.query<Family>(
    `select ${family} from workflow_runs r join chats p on p.id=r.parent_chat_id
    where r.id=$1 and ${linked}`,
    [runId]
  );
  const [current] = await visibleTeams(rows, visible);
  if (
    !current ||
    current.parentChatId !== run.parentChatId ||
    (run.chatId !== current.parentChatId && !current.children.includes(run.chatId)) ||
    tasks.rows.some((t) => t.chatId && !current.children.includes(t.chatId))
  )
    return {};
  const team: TeamChat = { run, steps: [], messages: [] };
  // Leave room for both handoffs and coordination on long runs.
  let bytes = 0;
  for (const { name, cli, ...row } of tasks.rows) {
    const step: TeamStep = {
      ...row,
      ...identity({ name, cli, agentId: row.agentId, stage: row.stage }),
      files: row.files ?? undefined,
      finished: row.finished ?? undefined,
      chatId: row.chatId ?? undefined,
      summary:
        row.summary || (row.chatId && row.status === 'running' ? progress(row.chatId) : undefined)
    };
    bytes += Buffer.byteLength(JSON.stringify(step)) + 1;
    if (bytes > 60 * 1024 || team.steps.length === 100) {
      team.partial = true;
      break;
    }
    team.steps.push(step);
  }
  bytes = 0;
  for (const message of events.rows) {
    bytes += Buffer.byteLength(JSON.stringify(message)) + 1;
    if (bytes > 40 * 1024 || team.messages.length === 100) {
      team.partial = true;
      break;
    }
    team.messages.push(message);
  }
  team.steps.reverse();
  team.messages.reverse();
  const teamRevision = revision([team]);
  return known === teamRevision ? { teamRevision } : { team, teamRevision };
}
