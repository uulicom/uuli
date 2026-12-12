// One-time codes never belong in Uuli. The door keeps them out (`looksLikeOneTimeCode`, checked in
// `core/door.ts`); this takes out any kept before: list items, message moments, sent lines in the
// writing corpus, log events, messages kept as passages, claims and text built from them.
import { looksLikeOneTimeCode } from '@uuli/funnel';
import { memory } from '@uuli/memory';
import { codesOffClaims, codesOffTheList } from './truth/sweep.ts';

/** What went, by place. */
export interface CodesForgotten {
  keepers: number;
  moments: number;
  writing: number;
  events: number;
  passages: number;
  /** Claims whose words hold a code, and built text that does. */
  claims: number;
}

/** Takes every one-time code Uuli kept out of memory. Safe to run on every start. */
export async function forgetOneTimeCodes(): Promise<CodesForgotten> {
  const mem = await memory();
  const db = mem.db;
  const keepers = await codesOffTheList();

  const moments = (
    await db.query<{ id: string; detail: string }>(
      `select id, detail from moments where kind in ('message', 'alert') and detail is not null`
    )
  ).rows
    .filter((m) => looksLikeOneTimeCode(m.detail))
    .map((m) => m.id);
  if (moments.length) await db.query(`delete from moments where id = any($1)`, [moments]);

  const writing = (
    await db.query<{ id: string; text: string }>(
      `select id, text from writing where source = 'messages'`
    )
  ).rows
    .filter((w) => looksLikeOneTimeCode(w.text))
    .map((w) => w.id);
  if (writing.length) await mem.deleteWriting(writing);

  const logged = (
    await db.query<{ id: string; text: string }>(
      `select id, body->>'text' as text from events
       where kind in ('message', 'alert') and body ? 'text'`
    )
  ).rows
    .filter((e) => looksLikeOneTimeCode(e.text))
    .map((e) => e.id);
  const events = await mem.stripTextOf(logged);

  // The full text Uuli keeps: messages and alerts as passages.
  const passages = (
    await db.query<{ id: string; text: string }>(
      `select id, text from passages where kind in ('message', 'alert')`
    )
  ).rows
    .filter((p) => looksLikeOneTimeCode(p.text))
    .map((p) => p.id);
  if (passages.length) await mem.deletePassages({ ids: passages });

  // Claims hold someone's words; built text may repeat them.
  const truth = await codesOffClaims();

  return {
    keepers,
    moments: moments.length,
    writing: writing.length,
    events,
    passages: passages.length,
    claims: truth
  };
}
