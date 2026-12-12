import type { Db } from '@uuli/memory';

/** One thing that happened on the Mac, as the watcher noted it (the `moments` table). */
export interface Moment {
  id: string;
  at: string;
  source: string;
  app: string | null;
  kind: string;
  title: string;
  detail: string | null;
  who: string | null;
  conversation: string | null;
  from_me: boolean;
  minutes: number | null;
}

/** The moments from `start` up to `end`, earliest first. */
export async function dayMoments(db: Db, start: Date, end: Date): Promise<Moment[]> {
  const r = await db.query<Moment>(
    `select id, at, source, app, kind, title, detail, who, conversation, from_me, minutes
     from moments where at >= $1 and at < $2 order by at`,
    [start.toISOString(), end.toISOString()]
  );
  return r.rows;
}

/**
 * A moment's detail and who, as an exit may say them. A calendar event leaves with neither: the
 * Calendar switch promises the user's AI event titles only.
 */
export function sayable(
  m: Pick<Moment, 'kind' | 'detail' | 'who'>
): Pick<Moment, 'detail' | 'who'> {
  return m.kind === 'event' ? { detail: null, who: null } : { detail: m.detail, who: m.who };
}
