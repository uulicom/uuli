// Messages that are not the user's to act on: one behind a list item they waved off as "Not for
// me", and a mail that only copied them or reached them through a list or a Bcc. Recall never
// offers them as something coming up to plan on, and says so beside their words wherever they
// still come, so a plan or the next chat never turns them back into the user's task.
// docs/decisions/2026-12-08_a-mail-asks-you-only-when-it-is-to-you.md
import type { Db } from '@uuli/memory';
import { listRows } from '../truth/list.ts';

/** Why a message is not the user's to act on, as the line beside its words says it. */
export const NOT_THEIRS = {
  said: 'they said this is not for them: never plan on it or put it on their list',
  copied: 'a mail they were only copied on: not theirs to do unless they say so',
  group: 'a group mail not sent to them: not theirs to do unless they say so'
} as const;

/** An item's evidence id as the log's event id: a mail's is its own, a message's is prefixed. */
const eventIdOf = (evidence: string): string =>
  evidence.startsWith('mail:') || evidence.startsWith('messages:')
    ? evidence
    : `messages:${evidence}`;

/**
 * The event ids of messages not the user's to act on, each with why: the evidence of every item
 * waved off as "Not for me", then every received mail that was not on their To line.
 */
export async function notTheirs(db: Db): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  // The list as the truth layer holds it: a "Not for me" a later word took back no longer counts.
  const closed = await listRows({ status: 'done' });
  for (const r of closed.filter((k) => k.status === 'dismissed' && k.reason === 'not-mine'))
    if (Array.isArray(r.evidence))
      for (const e of r.evidence) if (typeof e === 'string') out.set(eventIdOf(e), NOT_THEIRS.said);
  const mail = await db.query<{ id: string; addressed: string }>(
    `select id, body->>'addressed' as addressed from events
      where source = 'mail' and body->>'addressed' in ('cc', 'none')`
  );
  for (const r of mail.rows)
    if (!out.has(r.id)) out.set(r.id, r.addressed === 'cc' ? NOT_THEIRS.copied : NOT_THEIRS.group);
  return out;
}
