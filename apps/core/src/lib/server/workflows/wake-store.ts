import { randomUUID } from 'node:crypto';
import type { Db, Tx } from '@uuli/memory';

type Wake = {
  id: string;
  slot: string;
  chat_id: string;
  run_id: string;
  body: string;
  nonce: string;
  attempts: number;
  due: Date | string;
};
export const reviewKey = 'parent-final-review';
export async function saveWake(
  tx: Tx,
  parent: string,
  run: string,
  slot: string,
  body: string,
  id: string = randomUUID()
) {
  const added = await tx.query(
    `insert into wake_events(id,chat_id,run_id,slot,body)
    values($1,$2,$3,$4,$5) on conflict do nothing returning id`,
    [id, parent, run, slot, body]
  );
  if (!added.rows.length) return;
  await tx.query(
    `update wake_events set status='cancelled',body='' where run_id=$1 and id<>$2
    and status='pending' and (slot=$3 or slot=$4 or $3='resume')`,
    [run, id, slot, reviewKey]
  );
  return id;
}

export async function claimWakes(db: Db, run: string, ids: string[]) {
  return db.transaction(async (tx) => {
    const rows = (
      await tx.query<Wake>(
        `select * from wake_events where run_id=$1 and id=any($2::text[])
      and status='pending' order by created_at,id for update`,
        [run, ids]
      )
    ).rows;
    if (!rows.length) return;
    const delay = Math.max(...rows.map((r) => new Date(r.due).getTime())) - Date.now();
    if (delay > 0) return { delay };
    const nonce = rows.find((r) => r.nonce)?.nonce ?? randomUUID();
    await tx.query(`update wake_events set status='delivering',nonce=$2 where id=any($1::text[])`, [
      rows.map((r) => r.id),
      nonce
    ]);
    return { nonce, rows };
  });
}

// A missing acknowledgement is safe to retry only before chat acceptance.
// Once accepted the provider may already have performed actions.
export async function finishWakes(
  db: Db,
  nonce: string,
  state: 'delivered' | 'cancelled' | 'dead_letter' | 'busy' | 'retry'
) {
  const retry = state === 'retry';
  const result = await db.query<Wake>(
    `update wake_events set
    status=case when $2='retry' and attempts>=3 then 'dead_letter'
      when $2 in ('retry','busy') then 'pending' else $2 end,
    body=case when $2='busy' or ($2='retry' and attempts<3) then body else '' end,
    attempts=attempts+$3,
    due=case when $2='retry' then now()+ (case attempts when 0 then 2 when 1 then 8 else 30 end)*interval '1 second' else now() end
    where nonce=$1 and status='delivering' returning *`,
    [nonce, state, retry ? 1 : 0]
  );
  return result.rows.some((r) => r.body);
}

export async function recoverWakes(db: Db) {
  // The user line and teamNonce are written in one chat transaction.
  await db.query(`update wake_events w set status='delivered',body='' where status in ('pending','delivering')
    and nonce is not null and exists(select 1 from chat_messages m where m.chat_id=w.chat_id
    and m.role='you' and m.trail->>'teamNonce'=w.nonce)`);
  await db.query(`update wake_events set status='pending' where status='delivering'`);
  await db.query(`update wake_events w set status='cancelled',body='' from workflow_runs r
    where w.run_id=r.id and w.status='pending' and r.status in ('completed','failed','cancelled')`);
  return (
    await db.query<Wake>(`select w.* from wake_events w join workflow_runs r on w.run_id=r.id
    where w.status='pending' and r.status<>'interrupted' order by w.created_at`)
  ).rows;
}
