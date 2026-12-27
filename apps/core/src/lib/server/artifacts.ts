import { memory, type Db } from '@uuli/memory';
import type { Artifact, ArtifactAction, Result } from '@uuli/remote-protocol';
import { z } from 'zod';
import { markedPrivate } from './chat-privacy.ts';
import { inlineVersions } from './inline-creations.ts';
import { livePage, type ProgressSource } from '../chats/creations.ts';
import { desktopDev } from './homes.ts';
import { record } from './diagnostics.ts';
import { assertActive } from './remote/ledger.ts';

const label = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^[^\p{C}]+$/u);
const chatId = z.uuid();
const ref = { chatId, id: z.string().regex(/^[a-f0-9]{64}$/) };
const page = { chatId, line: z.uuid(), index: z.int().nonnegative() };
export const artifactActions = [
  z.strictObject({ type: z.literal('artifacts.versions'), ...page }),
  z.strictObject({
    type: z.literal('artifacts.draft'),
    ...page,
    id: ref.id,
    offset: z.int().nonnegative()
  }),
  z.strictObject({
    type: z.literal('artifacts.export'),
    ...page,
    id: ref.id,
    confirmed: z.literal(true)
  }),
  z.strictObject({
    type: z.literal('artifacts.project'),
    ...page,
    id: ref.id,
    confirmed: z.literal(true),
    name: label
  }),
  z.strictObject({ type: z.literal('artifacts.list') }),
  z.strictObject({
    type: z.literal('artifacts.save'),
    title: label.optional(),
    id: ref.id.optional(),
    chatId,
    line: z.uuid(),
    index: z.int().nonnegative()
  }),
  z.strictObject({ type: z.literal('artifacts.remove'), ...ref }),
  z.strictObject({ type: z.literal('artifacts.read'), ...ref, offset: z.int().nonnegative() }),
  z.strictObject({
    type: z.literal('artifacts.sync'),
    ...ref,
    revision: z.int().min(-1),
    edits: z
      .array(
        z.strictObject({
          key: z.string().regex(/^[\w.:-]{1,128}$/),
          value: z.string().max(16384).optional()
        })
      )
      .max(128)
  })
] as const;
export const artifactRequest = z.discriminatedUnion('type', artifactActions);

// Deliberately outside artifactActions. A phone may open and sync either saved
// version. Only the desktop reviewing the new page can give it a copy of progress.
const target = { ...page, id: ref.id };
export const progressRequest = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('artifacts.progress'), ...target }),
  z.strictObject({
    type: z.literal('artifacts.continue'),
    ...target,
    title: label.optional(),
    confirmed: z.literal(true),
    from: z.strictObject({
      id: ref.id,
      title: z.string().min(1).max(80),
      revision: z.int().positive(),
      saved: z.string().min(1).max(64)
    })
  })
]);

export async function artifactProgress(action: z.infer<typeof progressRequest>) {
  const db = (await memory()).db;
  const chat = action.chatId;
  return db.transaction(async (tx) => {
    const { rows } = await tx.query<{ id: string; title_private: boolean | null }>(
      'select id,title_private from chats where id=$1 and archived_at is null for share',
      [chat]
    );
    if (!rows.length || (await markedPrivate(rows, tx)).size) throw Error();
    const line = (
      await tx.query<{ id: string; text: string }>(
        `select id,text from chat_messages where chat_id=$1 and id=$2 and role='uuli'
         and not failed and not coalesce(trail ? 'internalPrompt',false)
         and not coalesce(trail ? 'blocked',false) for update`,
        [chat, action.line]
      )
    ).rows[0];
    const next =
      line &&
      inlineVersions(chat, line).find(
        (v) => v.id === action.id && v.index === action.index && v.file === 'index.html'
      );
    if (!next || Buffer.byteLength(next.source) > 1900000) throw Error();
    if (!livePage(next.source)) {
      if (action.type === 'artifacts.progress') return { live: false, sources: [] };
      throw Error();
    }
    const earlier = `from saved_artifacts a join chat_messages m on m.id=a.line and m.chat_id=a.chat_id
      join chat_messages target on target.id=$2 and target.chat_id=a.chat_id
      where a.chat_id=$1 and a.live and a.revision>0 and a.data <> '{}'::jsonb
      and m.created_at < target.created_at and m.role='uuli' and not m.failed
      and not coalesce(m.trail ? 'internalPrompt',false) and not coalesce(m.trail ? 'blocked',false)`;
    if (action.type === 'artifacts.progress') {
      const { rows } = await tx.query<ProgressSource>(
        `select a.id,a.title,a.revision,to_char(a.saved at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as saved ${earlier}
         order by m.created_at desc,a.saved desc limit 160`,
        [chat, action.line]
      );
      return { live: true, sources: rows };
    }
    const { from } = action;
    // Lock while checking the exact saved copy. Progress may have changed on the
    // phone, or this page may have been removed and saved again since review.
    const prior = (
      await tx.query<{ id: string; text: string; source: string }>(
        `select m.id,m.text,a.source ${earlier} and a.id=$3 and a.title=$4
         and a.revision=$5 and a.saved=$6::timestamptz for update of a,m`,
        [chat, action.line, from.id, from.title, from.revision, from.saved]
      )
    ).rows[0];
    if (
      !prior ||
      !inlineVersions(chat, prior).some(
        (v) => v.id === from.id && v.file === 'index.html' && v.source === prior.source
      )
    )
      throw Error();
    // Never replace an existing target, even if it was saved from a different
    // device while the question was open. Each revision keeps its own store.
    await tx.query(
      `insert into saved_artifacts(id,chat_id,line,title,source,live,data,revision)
       select $1,$2,$3,$4,$5,true,data,1 from saved_artifacts where id=$6 and chat_id=$2`,
      [next.id, chat, next.line, action.title ?? next.name, next.source, from.id]
    );
    await tx.query(
      `update chat_messages set trail=jsonb_set(
         coalesce(trail,'{"steps":[],"summary":"","ms":0}'::jsonb),'{artifactParents}',
         coalesce(trail->'artifactParents','{}'::jsonb)||$3::jsonb)
       where chat_id=$1 and id=$2`,
      [chat, next.line, JSON.stringify({ [next.id]: from.id })]
    );
    return {};
  });
}

export async function artifacts(
  action: ArtifactAction,
  active = () => true,
  side: 'phone' | 'desktop' = 'desktop'
) {
  await assertActive(active);
  const db = (await memory()).db;
  // Dev-only verification. No identifiers, field names, values or page content.
  const tracing = desktopDev() && Date.now() < Date.parse('2026-12-26T18:05:00Z');
  const result = await library(db, action, active).catch((error) => {
    if (tracing && action.type === 'artifacts.sync')
      record(
        'artifact.sync',
        { side, stage: 'blocked', revision: action.revision, edits: action.edits.length },
        'warn'
      );
    throw error;
  });
  if (tracing && action.type === 'artifacts.sync' && result.artifactState) {
    const stage = result.artifactConflict
      ? 'conflict'
      : action.edits.length
        ? 'write'
        : action.revision < 0
          ? 'open'
          : 'update';
    record('artifact.sync', {
      side,
      stage,
      revision: result.artifactState.revision,
      edits: action.edits.length
    });
  }
  if (action.type === 'artifacts.export' || action.type === 'artifacts.project') {
    const { saveCreation, promoteCreation } = await import('./creations.ts');
    await assertActive(active);
    if (action.type === 'artifacts.export') await saveCreation(action.chatId, action.id);
    else await promoteCreation(action.chatId, action.id, action.name);
  }
  await assertActive(active);
  return result;
}

// Bind the source and state to one exact saved version. A title is never an identifier.
export async function library(db: Db, a: ArtifactAction, active = () => true): Promise<Result> {
  return db.transaction(async (tx) => {
    if (a.type === 'artifacts.list') {
      const { rows } = await tx.query<
        Artifact & { title_private: boolean | null }
      >(`select a.id,a.title,a.live,a.saved,c.id as "chatId",c.title_private
    from saved_artifacts a join chats c on a.chat_id=c.id where c.archived_at is null order by a.saved desc,a.id desc limit 160`);
      const hidden = await markedPrivate(
        rows.map((r) => ({ id: r.chatId, title_private: r.title_private })),
        tx
      );
      const visible = rows.filter((r) => !hidden.has(r.chatId));
      if (!visible.length) return { artifacts: [] };
      // Follow explicit Keep progress edges, even when an intermediate version
      // was unpinned. Matching titles and Save separately never create edges.
      const links = await tx.query<{ chat_id: string; parents: Record<string, unknown> }>(
        `select chat_id, trail->'artifactParents' as parents from chat_messages
         where chat_id=any($1::text[]) and role='uuli' and trail ? 'artifactParents'
         and not failed and not coalesce(trail ? 'internalPrompt',false)
         and not coalesce(trail ? 'blocked',false)`,
        [[...new Set(visible.map((r) => r.chatId))]]
      );
      const parent = new Map<string, string>();
      for (const { chat_id, parents } of links.rows) {
        for (const [child, id] of Object.entries(parents ?? {})) {
          if (typeof id === 'string' && /^[a-f0-9]{64}$/.test(id))
            parent.set(chat_id + ':' + child, id);
        }
      }
      return {
        artifacts: visible.map(({ id, title, live, saved, chatId }) => {
          let familyId = id;
          const seen = new Set<string>();
          while (!seen.has(familyId)) {
            seen.add(familyId);
            const next = parent.get(chatId + ':' + familyId);
            if (!next) break;
            familyId = next;
          }
          return { id, title, live, saved, chatId, ...(familyId === id ? {} : { familyId }) };
        })
      };
    }
    const { rows } = await tx.query<{ id: string; title_private: boolean | null }>(
      'select id,title_private from chats where id=$1 and archived_at is null for share',
      [a.chatId]
    );
    if (!rows.length || (await markedPrivate(rows, tx)).size || !active()) throw Error();
    if (a.type === 'artifacts.versions') {
      const { rows } = await tx.query<{ id: string; text: string; trail: unknown }>(
        `select id,text,trail from chat_messages where chat_id=$1 and role='uuli' and not failed and text ilike '%</html>%' and not coalesce(trail ? 'internalPrompt',false) and not coalesce(trail ? 'blocked',false) order by created_at,id`,
        [a.chatId]
      );
      const history = new Map<string, string>();
      const all = rows
        .flatMap((line) => inlineVersions(a.chatId, line, history))
        .filter((x) => x.file === 'index.html');
      const anchor = all.find((v) => v.line === a.line && v.index === a.index);
      if (!anchor) throw Error();
      return {
        versions: all
          .filter((v) => v.group === anchor.group)
          .map((v, i) => ({
            id: v.id,
            index: v.index,
            line: v.line,
            title: v.name,
            version: i + 1
          }))
          .reverse()
          .slice(0, 120)
      };
    }
    if ('line' in a) {
      const line = (
        await tx.query<{ id: string; text: string }>(
          `select id,text from chat_messages where chat_id=$1 and id=$2 and role='uuli' and not coalesce(failed,false)
      and not coalesce(trail ? 'internalPrompt',false) and not coalesce(trail ? 'blocked',false)`,
          [a.chatId, a.line]
        )
      ).rows[0];
      const page =
        line &&
        inlineVersions(a.chatId, line).find((p) => p.index === a.index && p.file === 'index.html');
      if (!page || Buffer.byteLength(page.source) > 1900000 || !active()) throw Error();
      if (a.type !== 'artifacts.save') {
        if (a.id !== page.id) throw Error();
        return a.type === 'artifacts.draft' ? part(page.source, a.offset) : {};
      }
      if (a.id && a.id !== page.id) throw Error();
      const live = livePage(page.source);
      await tx.query(
        'insert into saved_artifacts(id,chat_id,line,title,source,live) values($1,$2,$3,$4,$5,$6) on conflict(id) do update set title=coalesce($7::text,saved_artifacts.title)',
        [page.id, a.chatId, a.line, a.title ?? page.name, page.source, live, a.title ?? null]
      );
      record('file.reuse', { outcome: 'ready' });
      return {};
    }
    const args = [a.id, a.chatId];
    if (a.type === 'artifacts.remove') {
      await tx.query('delete from saved_artifacts where id=$1 and chat_id=$2', args);
      return {};
    }
    if (a.type === 'artifacts.read') {
      const row = (
        await tx.query<{ source: string }>(
          'select source from saved_artifacts where id=$1 and chat_id=$2',
          args
        )
      ).rows[0];
      if (!row) throw Error();
      return part(row.source, a.offset);
    }
    const row = (
      await tx.query<{ revision: number; data: Record<string, string> }>(
        'select revision,data from saved_artifacts where id=$1 and chat_id=$2 and live for update',
        args
      )
    ).rows[0];
    if (!row || !active()) throw Error();
    const values: Record<string, string> = Object.assign(Object.create(null), row.data);
    if (a.revision !== row.revision)
      return {
        artifactState: { revision: row.revision, values },
        artifactConflict: !!a.edits.length
      };
    if (!a.edits.length) return {};
    for (const { key, value } of a.edits) {
      if (value === undefined) delete values[key];
      else {
        JSON.parse(value);
        values[key] = value;
      }
    }
    if (Buffer.byteLength(JSON.stringify(values)) > 48 * 1024 || Object.keys(values).length > 1024)
      throw Error();
    await tx.query(
      'update saved_artifacts set data=$3::jsonb,revision=revision+1 where id=$1 and chat_id=$2',
      [...args, JSON.stringify(values)]
    );
    return { artifactState: { revision: row.revision + 1, values } };
  });
}

function part(source: string, offset: number) {
  if (offset >= source.length) throw Error();
  let end = Math.min(source.length, offset + 16000);
  if (/[\uD800-\uDBFF]/.test(source.charAt(end - 1))) end--;
  return {
    artifactPart: { text: source.slice(offset, end), ...(end < source.length ? { next: end } : {}) }
  };
}
