import { createHash, randomUUID } from 'node:crypto';
import type { AgentDefinition, SpecialistTarget, StageDefinition } from '@uuli/contract';
import type { Db, Tx } from '@uuli/memory';
import { error } from '@sveltejs/kit';
import { z } from 'zod';
import { avatarIcon } from './identity.ts';
import { starters } from './library.ts';
import { roster } from './store.ts';

const key = z.string().min(1).max(128);
export const retirementRequest = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('delete'),
    agentId: key,
    folder: key.optional(),
    revision: key,
    replacement: key.nullable()
  }),
  z.strictObject({ action: z.literal('undo-delete'), agentId: key, token: z.uuid() }),
  z.strictObject({ action: z.literal('restore-starters') })
]);

type Flow = {
  id: string;
  name: string;
  slug: string;
  folderId?: string | null;
  stages: StageDefinition[];
};
type Undo = {
  token: string;
  virtual: boolean;
  notes: { key: string; note: string }[];
  replacement: string | null;
  links: { id: string; stages: Pick<StageDefinition, 'id' | 'agentId' | 'agentIds'>[] }[];
};

function uses(stage: StageDefinition, id: string) {
  return stage.agentId === id || stage.agentIds?.includes(id);
}

// Include all folders for a global agent and virtual starters that have never been run.
async function inspect(
  tx: Tx,
  id: string,
  folder: string | undefined,
  targets: SpecialistTarget[]
) {
  const team = await roster(tx, folder, targets);
  const agent = team.find((a) => a.id === id) ?? error(404);
  const saved = (
    await tx.query<Flow>(
      'select id,name,slug,folder_id as "folderId",stages from workflows order by id'
    )
  ).rows;
  const defaults = starters();
  const flows: Flow[] = [
    ...saved,
    ...defaults.filter((s) => !saved.some((f) => f.id === s.id))
  ].filter((f) => f.stages.some((s) => uses(s, id)));
  const stages = flows.flatMap((flow) =>
    flow.stages.flatMap((s, i) =>
      uses(s, id) ? [{ id: flow.id, name: flow.name, stage: s.name, number: i + 1 }] : []
    )
  );
  const replacements = team
    .filter(
      (a) =>
        a.id !== id &&
        flows.every(
          (flow) =>
            (!a.folderId || a.folderId === flow.folderId) &&
            !flow.stages.some((s) => uses(s, id) && s.agentIds?.includes(a.id))
        )
    )
    .map((a) => a.id);
  const active = (
    await tx.query<{ count: number }>(
      `
    select count(*)::int as count from workflow_runs r
    where (r.status in ('running','queued','draft','needs_user','interrupted','paused_quota') or r.status like 'waiting_%')
    and (exists(select 1 from workflow_tasks t where t.run_id=r.id and t.agent_id=$1)
      or r.stages @> jsonb_build_array(jsonb_build_object('agentId',$1::text))
      or r.stages @> jsonb_build_array(jsonb_build_object('agentIds',jsonb_build_array($1::text)))
      or r.stages @> jsonb_build_array(jsonb_build_object('workers',jsonb_build_array(jsonb_build_object('id',$1::text)))))`,
      [id]
    )
  ).rows[0].count;
  const revision = createHash('sha256')
    .update(JSON.stringify([agent.id, agent.name, flows, active]))
    .digest('hex');
  return { agent, flows, impact: { stages, replacements, active, revision } };
}
export async function impact(
  db: Db,
  id: string,
  folder: string | undefined,
  targets: SpecialistTarget[]
) {
  return (await inspect(db, id, folder, targets)).impact;
}

async function retire(tx: Tx, agent: AgentDefinition, flows: Flow[], replacement: string | null) {
  const id = agent.id;
  const virtual =
    !!agent.builtin && !(await tx.query('select 1 from agents where id=$1', [id])).rows.length;
  if (virtual) {
    await tx.query(
      `insert into agents(id,name,slug,scope,builtin,role,icon,summary,instructions,personality,target)
    values ($1,$2,$3,'global',true,$4,$5,$6,$7,$8,$9)`,
      [
        id,
        agent.name,
        'retired:' + id,
        agent.role,
        agent.icon,
        agent.summary,
        agent.instructions,
        agent.personality ?? '',
        JSON.stringify(agent.target)
      ]
    );
  }
  const notes = (
    await tx.query<{ key: string; note: string }>(
      "select key,value->'agentNotes'->>$1::text as note from settings where key like 'folder-defaults:%' and value->'agentNotes' ? $1 for update",
      [id]
    )
  ).rows;
  for (const { key } of notes)
    await tx.query("update settings set value=value #- array['agentNotes',$2] where key=$1", [
      key,
      id
    ]);
  const undo: Undo = { token: randomUUID(), virtual, notes, replacement, links: [] };
  if (replacement)
    for (const flow of flows) {
      const stages = flow.stages.map((s) => ({
        ...s,
        agentId: s.agentId === id ? replacement : s.agentId,
        agentIds: s.agentIds?.map((a) => (a === id ? replacement : a))
      }));
      await tx.query(
        `
      insert into workflows(id,name,slug,stages,scope,builtin) values($1,$2,$3,$4,'global',true)
      on conflict(id) do update set stages=excluded.stages,updated_at=now()`,
        [flow.id, flow.name, flow.slug, JSON.stringify(stages)]
      );
      undo.links.push({
        id: flow.id,
        stages: flow.stages
          .filter((s) => uses(s, id))
          .map(({ id, agentId, agentIds }) => ({ id, agentId, agentIds }))
      });
    }
  await tx.query('update agents set deleted_at=now(),retirement=$2 where id=$1', [
    id,
    JSON.stringify(undo)
  ]);
  return { token: undo.token };
}

async function restore(tx: Tx, id: string, undo: Undo, immediate: boolean) {
  // Restore only untouched links. Explicit starter restoration keeps later replacements.
  if (immediate && undo.replacement)
    for (const link of undo.links) {
      const current = (
        await tx.query<{ stages: StageDefinition[] }>('select stages from workflows where id=$1', [
          link.id
        ])
      ).rows[0];
      if (!current) continue;
      let changed = false;
      for (const stage of current.stages) {
        const prior = link.stages.find((s) => s.id === stage.id);
        if (!prior) continue;
        if (prior.agentId === id && stage.agentId === undo.replacement) {
          stage.agentId = id;
          changed = true;
        }
        if (
          prior.agentIds?.includes(id) &&
          stage.agentIds?.includes(undo.replacement) &&
          !stage.agentIds.includes(id)
        ) {
          stage.agentIds = stage.agentIds.map((a) => (a === undo.replacement ? id : a));
          changed = true;
        }
      }
      if (changed)
        await tx.query('update workflows set stages=$2,updated_at=now() where id=$1', [
          link.id,
          JSON.stringify(current.stages)
        ]);
    }
  for (const { key, note } of undo.notes) {
    await tx.query(
      `update settings set value=jsonb_set(value,'{agentNotes}',coalesce(value->'agentNotes','{}') || jsonb_build_object($2::text,$3::text))
      where key=$1 and not coalesce(value->'agentNotes' ? $2,false)`,
      [key, id, note]
    );
  }
  // Virtual starters follow current providers again after the tombstone is gone.
  if (undo.virtual) await tx.query('delete from agents where id=$1', [id]);
  else await tx.query('update agents set deleted_at=null,retirement=null where id=$1', [id]);
}

export async function changeRoster(db: Db, input: unknown, targets: SpecialistTarget[]) {
  const parsed = retirementRequest.safeParse(input);
  if (!parsed.success) error(400);
  const req = parsed.data;
  const result = await db.transaction(async (tx) => {
    await tx.exec('lock table agents, workflows in share row exclusive mode');
    if (req.action === 'delete') {
      const { agent, flows, impact } = await inspect(tx, req.agentId, req.folder, targets);
      if (
        req.revision !== impact.revision ||
        (req.replacement && !impact.replacements.includes(req.replacement))
      )
        error(409);
      return retire(tx, agent, flows, req.replacement);
    }
    const starters = req.action === 'restore-starters';
    const { rows } = await tx.query<{ id: string; retirement: Undo }>(
      'select id,retirement from agents where deleted_at is not null and ' +
        (starters ? 'builtin' : "id=$1 and retirement->>'token'=$2"),
      starters ? [] : [req.agentId, req.token]
    );
    if (!starters && !rows.length) error(409);
    for (const row of rows) await restore(tx, row.id, row.retirement, !starters);
    return { restored: rows.length };
  });
  if (req.action === 'delete')
    await (await import('../coordination.ts')).invalidateAgentCoordination([req.agentId]);
  return result;
}

// Leave time for Undo. Retain even archived conversations and unstarted run snapshots.
// Builtin tombstones must survive to suppress the virtual starter.
export async function collectRetired(db: Db) {
  await db.transaction(async (tx) => {
    const { rows } = await tx.query<{ icon: string }>(`delete from agents a where not builtin
      and deleted_at < now()-interval '1 minute'
      and not exists(select 1 from chats where context='agent:'||a.id)
      and not exists(select 1 from workflow_tasks where agent_id=a.id)
      and not exists(select 1 from egress where agent_id=a.id)
      and not exists(select 1 from workflow_runs where stages @> jsonb_build_array(jsonb_build_object('agentId',a.id))
        or stages @> jsonb_build_array(jsonb_build_object('agentIds',jsonb_build_array(a.id)))
        or stages @> jsonb_build_array(jsonb_build_object('workers',jsonb_build_array(jsonb_build_object('id',a.id)))))
      and not exists(select 1 from chat_messages where trail->'guest'->>'id'=a.id)
      returning icon`);
    for (const { icon } of rows)
      if (avatarIcon.test(icon))
        await tx.query(
          'delete from settings where key=$1 and not exists(select 1 from agents where icon=$2)',
          ['agent-' + icon, icon]
        );
  });
}
