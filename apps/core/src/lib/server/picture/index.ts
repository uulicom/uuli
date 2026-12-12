// The picture of the person, read: cares, what the user told Uuli and what chats learned (from the
// truth layer, as it stands), and lessons, into typed lines (`readPicture`). Rules are pure, in
// `effects.ts`. Callers pass the gate's `keep`.
import { memory } from '@uuli/memory';
import { listCares } from '../cares/store.ts';
import { LEARNED_BY } from '../learned.ts';
import type { Lesson, LessonKind } from '../lessons/index.ts';
import { onlyNotRight, toldUuli } from '../truth/bind.ts';
import { standing } from '../truth/now.ts';
import { careLine, claimLine, LESSON_EFFECTS, lessonLine } from './effects.ts';
import type { Picture, PictureLine } from './types.ts';

/** The lesson kinds that give a picture line. */
const LESSON_KINDS = (Object.keys(LESSON_EFFECTS) as LessonKind[]).filter(
  (k) => LESSON_EFFECTS[k] !== null
);

/** The lessons in force of the kinds that give a line, most repeated first. */
async function lessonsInForce(): Promise<Lesson[]> {
  const r = await (
    await memory()
  ).db.query<Lesson>(
    `select * from lessons where status = 'active' and kind = any($1) order by count desc, at desc`,
    [LESSON_KINDS]
  );
  return r.rows.map((l) => ({
    ...l,
    at: new Date(l.at).toISOString(),
    undone_at: l.undone_at ? new Date(l.undone_at).toISOString() : null
  }));
}

/**
 * Every line Uuli holds about the user: cares not declined, what they told Uuli and what chats
 * learned as it stands now (a line they replaced is gone, their word in its place), and lessons in
 * force.
 */
export async function readPicture(): Promise<Picture> {
  const [cares, told, lessons] = await Promise.all([
    listCares(),
    standing({ sources: ['you', LEARNED_BY], slots: [null] }),
    lessonsInForce()
  ]);
  const lines = [
    ...cares.map(careLine),
    // A bare "That's wrong" takes a line out; it tells nothing itself. Words said about one list
    // item ("move it to Friday" in Change…) stay with that item: without it they say nothing about
    // the user, and an AI reading them alone could take them as a plan.
    ...told
      .filter((c) => toldUuli(c) && !onlyNotRight(c) && !c.subject.startsWith('item:'))
      .map((c) => claimLine(c, LEARNED_BY)),
    ...lessons.map(lessonLine)
  ];
  return { lines: lines.filter((l): l is PictureLine => l !== null) };
}

/** The exit guard's keep: the lines the never-say rules let out now, in the order given. */
export type Keep = <T extends { text: string; vector?: number[] | null }>(
  lines: T[]
) => Promise<T[]>;
