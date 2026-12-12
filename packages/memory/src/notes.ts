// Notes abilities put on Home. `Memory` exposes these as its methods, and they are the only way
// the `notes` table is written. A note is kept so Home still shows it after a restart.
import type { Db } from './db.ts';
import type { Note } from '@uuli/contract';

/** A note with the ability that made it. */
export type HeldNote = Note & { ability: string };

/**
 * Replaces an ability's notes with these, in one step, so Home never sees half a run. The same id
 * twice is the same note: the later one is kept.
 */
export async function setNotes(db: Db, ability: string, notes: Note[]): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.query(`delete from notes where ability = $1`, [ability]);
    for (const n of notes)
      await tx.query(
        `insert into notes (id, ability, text, about, at) values ($1, $2, $3, $4, $5)
         on conflict (id) do update set ability = excluded.ability, text = excluded.text,
           about = excluded.about, at = excluded.at, made = now()`,
        [n.id, ability, n.text, n.about ?? null, n.at ?? null]
      );
  });
}

/** The notes still to show at `now`: those with no time, or a time after it, soonest first. */
export async function notes(db: Db, now: Date): Promise<HeldNote[]> {
  const r = await db.query<{
    id: string;
    ability: string;
    text: string;
    about: string | null;
    at: Date | null;
  }>(
    `select id, ability, text, about, at from notes where at is null or at > $1
      order by at nulls last, made, id`,
    [now.toISOString()]
  );
  return r.rows.map((n) => ({
    id: n.id,
    ability: n.ability,
    text: n.text,
    ...(n.about !== null && { about: n.about }),
    ...(n.at !== null && { at: n.at.toISOString() })
  }));
}
