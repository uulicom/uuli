import { plainText } from '../ui/markdown.ts';
import { record } from './diagnostics.ts';
import { memory } from '@uuli/memory';
import type { Trail } from '../chats/progress.ts';
import { undoChange } from './truth/bind.ts';
import { reviseTellings } from './truth/formed.ts';
import { CHAT_APP, keepTold, TOLD_MAX_CHARS } from './you-told.ts';
import { remember } from './watch/keepers.ts';
import { rerunAbilities } from './abilities/run.ts';

type Save = { line: string; kind: 'savedNote' | 'savedTask'; undo?: string; edit?: string };
export type LineSaveResult = {
  saved?: string;
  held?: string;
  already?: true;
  changed?: true;
  removed?: true;
  limit?: number;
};

// Two clicks on the same line must never create two tasks or turn a repeated save into an undo.
const pending = new Set<string>();
export async function saveChatLine(chat: string, request: Save): Promise<LineSaveResult | null> {
  let result: LineSaveResult | null = null;
  try {
    result = await applySave(chat, request);
    return result;
  } finally {
    const outcome = result?.saved
      ? 'saved'
      : result?.removed
        ? 'removed'
        : result?.already
          ? 'already'
          : result?.held
            ? 'held'
            : result?.changed
              ? 'changed'
              : 'failed';
    record('chat.save', { kind: request.kind, outcome });
  }
}

async function applySave(chat: string, request: Save): Promise<LineSaveResult | null> {
  const { line, kind, undo, edit } = request;
  const key = line + ':' + kind;
  if (pending.has(key)) return null;
  pending.add(key);
  try {
    const mem = await memory();
    const db = mem.db;
    const {
      rows: [message]
    } = await db.query<{ role: string; text: string; trail: Trail | null }>(
      `select role,text,trail from chat_messages where id=$1 and chat_id=$2 and not failed and trim(text)<>''`,
      [line, chat]
    );
    if (!message) return null;
    const existing = message.trail?.[kind];
    if (undo !== undefined) {
      if (!existing || existing.id !== undo) return null;
      if ('change' in existing) {
        const note = existing;
        const change = await mem.truthChange(note.change);
        if (change && !change.undoneAt && change.action === 'told') {
          const [claim] = await mem.claims({ ids: change.undo.added });
          if (claim && claim.evidence.some((id) => id === note.id)) {
            if (claim.evidence.length > 1)
              await reviseTellings(
                claim,
                claim.evidence.filter((id) => id !== note.id)
              );
            else if (claim.status === 'standing') await undoChange(note.change);
          }
        }
      } else {
        // Only remove the new row this button made if it is still exactly as saved.
        const task = existing;
        const deleted = await db.query(
          `delete from keepers k where id=$1 and kind='remember' and md5(to_jsonb(k)::text)=$2 returning id`,
          [task.id, task.version]
        );
        if (
          !deleted.rows.length &&
          (await db.query('select id from keepers where id=$1', [task.id])).rows.length
        )
          return { changed: true };
      }
      await db.query(`update chat_messages set trail=trail - $2::text where id=$1`, [line, kind]);
      await rerunAbilities();
      return { removed: true };
    }
    if (existing) return { saved: existing.id };
    if (edit !== undefined && (kind !== 'savedNote' || message.role !== 'you')) return null;
    const words = plainText(edit ?? message.text);
    const limit = kind === 'savedNote' ? TOLD_MAX_CHARS : 200;
    const text = words.slice(0, limit);
    if (!text) return null;
    let link: NonNullable<Trail[typeof kind]>;
    if (kind === 'savedNote') {
      const note = await keepTold(text, 'remember', { text, app: CHAT_APP });
      if ('held' in note) return { held: note.held };
      if (!note.fresh || note.change === null) return { already: true };
      link = { id: note.event, change: note.change };
    } else {
      const added = await remember(db, text, { app: CHAT_APP, typed: message.role === 'you' });
      if (!added.ok) return { held: added.held };
      if (added.already) return { already: true };
      const {
        rows: [item]
      } = await db.query<{ version: string }>(
        'select md5(to_jsonb(k)::text) as version from keepers k where id=$1',
        [added.id]
      );
      link = { id: added.id, version: item.version };
    }
    await db.query(
      `update chat_messages set trail=jsonb_set(coalesce(trail,'{"steps":[],"ms":0,"summary":""}'::jsonb),array[$2::text],$3::jsonb) where id=$1`,
      [line, kind, JSON.stringify(link)]
    );
    return { saved: link.id, ...(words.length > limit ? { limit } : {}) };
  } finally {
    pending.delete(key);
  }
}
