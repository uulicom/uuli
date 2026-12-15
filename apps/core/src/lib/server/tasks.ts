import { randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import type { AccessChoice } from '@uuli/contract';
import { memory } from '@uuli/memory';
import { isMessageHandle } from '@uuli/platform';
import type { TaskFlags, TaskIndex } from '#lib/keepers/list-board.ts';
import { sensitiveInput } from './direct-input.ts';
import { shownChats } from './chat-privacy.ts';
import { savedDrafts } from './drafts.ts';
import { listRow } from './truth/list.ts';
import { secondLook, wroteBefore, type ReadyStatus } from './ready/index.ts';

export async function taskIndex(): Promise<TaskIndex> {
  const { db } = await memory();
  const rows = await db.query<TaskFlags & { item_id: string }>('select * from task_details');
  return Object.fromEntries(
    rows.rows.map(({ item_id, priority, started }) => [item_id, { priority, started }])
  );
}

async function attachment(id: string) {
  if (id.startsWith('draft:')) {
    const entry = (await savedDrafts()).find((d) => 'draft:' + d.id === id);
    if (entry && !sensitiveInput(entry.title, basename(entry.file)))
      return { title: basename(entry.file), href: '/make?draft=' + encodeURIComponent(entry.id) };
  } else {
    const node = await (await memory()).node(id);
    if (
      node &&
      !node.hidden &&
      node.kind === 'file' &&
      node.source === 'files' &&
      node.key &&
      !sensitiveInput(node.label)
    )
      return { title: node.label, file: id };
  }
  return null;
}

type Message = {
  id: string;
  to_handle: string;
  text: string;
  status: ReadyStatus;
  sent_at: string | null;
  created: string;
  checks: string[];
  result: string | null;
};
type Reply = { id: string; who: string | null; at: string; text: string };
async function canReadMessages() {
  const access = await (await memory()).getSetting<AccessChoice>('access');
  return !!(access?.sources?.messages && access.deep?.messages);
}

export async function contacts(query: string) {
  if (!query.trim() || !(await canReadMessages())) return [];
  const { db } = await memory();
  const found = await db.query<{ name: string; handle: string }>(
    `select distinct on (conversation) who as name,conversation as handle
 from passages where source='messages' and app='Messages' and kind='message' and from_me=false
 and who is not null and position(lower($1) in lower(who))>0
 order by conversation,at desc limit 8`,
    [query.trim()]
  );
  return found.rows.filter((r) => isMessageHandle(r.handle));
}

export async function taskMessages(id: string) {
  const { db } = await memory();
  const reading = await canReadMessages();
  const rows = await db.query<Message>(
    `select id,to_handle,text,status,sent_at,created,checks,result from ready
 where item_id=$1 and id like 'task:%' and status<>'dismissed' order by created desc limit 50`,
    [id]
  );
  // Require the actual outgoing line in this one-to-one thread. Stop at the next
  // outgoing line. Later messages are context, never proof someone agreed.
  const messages = await Promise.all(
    rows.rows.map(async (m) => {
      let replies: Reply[] = [];
      if (reading && m.status === 'sent' && m.sent_at) {
        const found = await db.query<Reply>(
          `with thread as (
 select id,who,at,text,from_me from passages where source='messages' and app='Messages' and kind='message'
 and conversation=$1 and at between $2::timestamptz - interval '5 seconds' and $2::timestamptz + interval '2 days'
 ), anchor as (select at from thread where from_me and text=$3 and at <= $2::timestamptz + interval '1 minute' order by at limit 1)
 select t.id,t.who,t.at,t.text from thread t,anchor a where not t.from_me and t.at>a.at and not exists
 (select 1 from thread x where x.from_me and x.at>a.at and x.at<=t.at) order by t.at limit 8`,
          [m.to_handle, m.sent_at, m.text]
        );
        replies = found.rows;
      }
      return { ...m, replies };
    })
  );
  return { messages, reading };
}

export async function taskSpace(id: string) {
  if (!(await listRow(id))) return null;
  const { db } = await memory();
  const entries = await db.query<{ id: string; note: string | null; created: string }>(
    'select id,note,created from task_entries where item_id=$1 order by created desc',
    [id]
  );
  const notes = entries.rows.filter((e) => e.note !== null);
  const work = await Promise.all(
    entries.rows
      .filter((e) => e.note === null)
      .map(async (e) => ({ id: e.id, link: await attachment(e.id) }))
  );
  const linked = await db.query<{
    id: string;
    title: string;
    title_private: boolean | null;
    created_at: string;
  }>(
    'select id,title,title_private,created_at from chats where context=$1 order by updated_at desc',
    ['task:' + id]
  );
  const chats = (await shownChats(linked.rows)).map(({ id, title }) => ({ id, title }));
  const count = await db.query<{ n: number }>(
    "select count(*)::int as n from ready where item_id=$1 and id like 'task:%' and status<>'dismissed'",
    [id]
  );
  return { notes, work, chats, messages: count.rows[0].n };
}

export async function changeTask(body: Record<string, unknown>) {
  const { id, priority, started, action } = body;
  if (typeof id !== 'string' || !id) return null;
  const k = await listRow(id);
  if (!k) return null;
  const { db } = await memory();
  if (action === 'remove' && typeof body.entry === 'string') {
    await db.query('delete from task_entries where item_id=$1 and id=$2', [id, body.entry]);
    return { ok: true };
  }
  if ((k.status !== 'open' && k.status !== 'maybe-changed') || k.unsure || k.kind === 'scam')
    return null;
  if (action === 'note' || action === 'attach') {
    let entry: string;
    let note: string | null = null;
    if (action === 'note') {
      if (
        typeof body.text !== 'string' ||
        !body.text.trim() ||
        body.text.length > 8000 ||
        sensitiveInput(body.text)
      )
        return null;
      note = body.text.trim();
      entry = randomUUID();
    } else {
      if (typeof body.entry !== 'string' || !(await attachment(body.entry))) return null;
      entry = body.entry;
    }
    await db.query(
      'insert into task_entries(item_id,id,note) values($1,$2,$3) on conflict do nothing',
      [id, entry, note]
    );
    return { ok: true };
  }
  if (action === 'review') {
    if (typeof body.to !== 'string' || typeof body.text !== 'string' || body.text.length > 4000)
      return null;
    const text = body.text.trim();
    const handle = body.to.trim().replace(/^(?!.*@)[\d+(). -]+$/, (s) => s.replace(/[(). -]/g, ''));
    if (
      !text ||
      !isMessageHandle(handle) ||
      handle.length > 254 ||
      /[\x00-\x1f,;<>]/.test(handle) ||
      sensitiveInput(text) ||
      sensitiveInput(handle)
    )
      return null;
    const checks = secondLook(text, !(await canReadMessages()) || !(await wroteBefore(handle)));
    const key = 'task:' + randomUUID();
    // A reviewed message keeps its original recipient and wording until the replacement
    // passes the same checks. A fresh id invalidates any approval for the old version.
    if (body.replace !== undefined) {
      if (typeof body.replace !== 'string' || !body.replace.startsWith('task:')) return null;
      const changed = await db.query(
        `update ready set id=$1,to_handle=$3,text=$4,draft=$4,checks=$5::jsonb
         where item_id=$2 and id=$6 and status='ready' returning id`,
        [key, id, handle, text, JSON.stringify(checks), body.replace]
      );
      return changed.rows.length ? { ok: true, id: key } : null;
    }
    await db.query(
      `insert into ready (id,item_id,channel,app,to_handle,text,draft,checks)
 values($1,$2,'messages','Messages',$3,$4,$4,$5::jsonb)`,
      [key, id, handle, text, JSON.stringify(checks)]
    );
    return { ok: true, id: key };
  }
  if (
    action !== undefined ||
    (priority === undefined && started === undefined) ||
    (priority !== undefined && priority !== 1 && priority !== 0 && priority !== -1) ||
    (started !== undefined && typeof started !== 'boolean')
  )
    return null;
  const updated = await db.query<TaskFlags>(
    `insert into task_details (item_id,priority,started)
 values ($1,coalesce($2::smallint,0),coalesce($3::boolean,false))
 on conflict(item_id) do update set priority=coalesce($2,task_details.priority),started=coalesce($3,task_details.started)
 returning priority,started`,
    [id, priority ?? null, started ?? null]
  );
  return updated.rows[0];
}
