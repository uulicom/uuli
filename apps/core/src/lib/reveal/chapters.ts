import type { Observation, Reveal, ScriptBeat } from '@uuli/contract';

/**
 * A reveal's chapters, read for the stage. A person is broad, so a reveal is
 * told in chapters (one side of them each) and only the strongest claims are
 * spoken; the rest wait inside their chapter to be explored. An older reveal
 * has no chapters, and every function here answers "none" for it, so the
 * player plays it exactly as it always did.
 */
export interface ChapterView {
  id: string;
  title: string;
  subtitle?: string;
  /** The chapter's share of the person's attention, 0 to 1, when it was measured. */
  attention?: number;
  /** Everything inside, in the order the reveal gave. Never empty. */
  observations: Observation[];
  /** The claim that stands for the chapter on its card: the one with the most attention. */
  lead: Observation;
}

/** The chapters with their observations found, empty ones dropped, strongest first as given. */
export function readChapters(reveal: Reveal): ChapterView[] {
  if (!reveal.chapters?.length) return [];
  const byId = new Map(reveal.observations.map((o) => [o.id, o]));
  const placed = new Set<string>();
  const out: ChapterView[] = [];
  for (const chapter of reveal.chapters) {
    const ids = [
      ...chapter.observationIds,
      // An observation that names this chapter belongs to it even if the chapter forgot to list it.
      ...reveal.observations.filter((o) => o.chapterId === chapter.id).map((o) => o.id)
    ];
    const observations: Observation[] = [];
    for (const id of ids) {
      const o = byId.get(id);
      if (o && !placed.has(id)) {
        placed.add(id);
        observations.push(o);
      }
    }
    if (observations.length === 0) continue;
    out.push({
      id: chapter.id,
      title: chapter.title,
      subtitle: chapter.subtitle,
      attention: share(chapter.attention),
      observations,
      lead: strongest(observations)
    });
  }
  // Nothing found is ever dropped: what no chapter claimed is kept in one of its own, last.
  const loose = reveal.observations.filter((o) => !placed.has(o.id));
  if (out.length && loose.length) {
    out.push({
      id: 'rv-loose',
      title: 'Also noticed',
      observations: loose,
      lead: strongest(loose)
    });
  }
  return out;
}

function share(value: number | undefined): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return undefined;
  return Math.min(1, value);
}

function strongest(observations: Observation[]): Observation {
  return observations.reduce((best, o) => ((o.attention ?? 0) > (best.attention ?? 0) ? o : best));
}

/**
 * A share of attention in words a person would use. It is an estimate from
 * counts, so it is said as "about", in plain fractions, and never as a
 * percentage: a percentage would claim a precision the measure does not have.
 */
export function attentionWords(value: number | undefined): string {
  const a = share(value);
  if (a === undefined) return '';
  if (a >= 0.9) return 'Nearly all of your attention';
  if (a >= 0.62) return 'Most of your attention';
  if (a >= 0.42) return 'About half of your attention';
  if (a >= 0.29) return 'About a third of your attention';
  if (a >= 0.225) return 'About a quarter of your attention';
  if (a >= 0.17) return 'About a fifth of your attention';
  if (a >= 0.14) return 'About a sixth of your attention';
  if (a >= 0.11) return 'About an eighth of your attention';
  if (a >= 0.07) return 'About a tenth of your attention';
  if (a >= 0.035) return 'About a twentieth of your attention';
  return 'A sliver of your attention';
}

/** "1 thing", "5 things". */
export function things(n: number): string {
  return n === 1 ? '1 thing' : `${n} things`;
}

/** A run of neighbours on the progress bar: a chapter's beats, or a chapter's observations. */
export interface ProgressGroup {
  label: string;
  /** Index of the group's first item in the flat list. */
  start: number;
  count: number;
}

/**
 * A beat as the stage plays it: the reveal's own beats, and one the stage adds
 * itself. "These are your people" is not written by the AI (it knows no faces):
 * when the owner has named people in Photos, the player puts the scene in.
 */
export type StageBeat = Omit<ScriptBeat, 'kind'> & { kind: ScriptBeat['kind'] | 'people' };

export const PEOPLE_BEAT = 'rv-people';

/**
 * The script the stage plays. With people, their scene goes in after the last
 * chapter and before the ending (the question, the help, the close). With none,
 * or for a reveal with no such ending, the script is the reveal's own.
 */
export function stageScript(reveal: Reveal, peopleLine: string | undefined): StageBeat[] {
  const script: StageBeat[] = reveal.script;
  if (!peopleLine || !script.length) return script;
  const ending = script.findIndex(
    (b) => b.kind === 'question' || b.kind === 'help' || b.kind === 'close'
  );
  const at = ending < 0 ? script.length : ending;
  const beat: StageBeat = { id: PEOPLE_BEAT, kind: 'people', text: peopleLine };
  return [...script.slice(0, at), beat, ...script.slice(at)];
}

/**
 * The script cut into the runs the progress bar shows: what comes before the
 * first chapter, each chapter (its title card and the claims spoken under it),
 * the owner's people when they have a scene, and the ending (question, help,
 * close). A script with no chapter cards is one run, which draws as the plain
 * row of beats it always was.
 */
export function beatGroups(script: StageBeat[], chapters: ChapterView[]): ProgressGroup[] {
  const titled = chapters.length > 0 && script.some((b) => b.kind === 'chapter');
  if (!titled) return [{ label: '', start: 0, count: script.length }];
  const groups: ProgressGroup[] = [];
  let ending = false;
  script.forEach((b, i) => {
    const last = groups[groups.length - 1];
    const closes = b.kind === 'question' || b.kind === 'help' || b.kind === 'close';
    if (b.kind === 'chapter') {
      const title = chapters.find((c) => c.id === b.chapterId)?.title ?? b.text;
      groups.push({ label: title, start: i, count: 1 });
      ending = false;
    } else if (b.kind === 'people') {
      groups.push({ label: 'Your people', start: i, count: 1 });
    } else if (closes && !ending && last) {
      groups.push({ label: 'The ending', start: i, count: 1 });
      ending = true;
    } else if (last) last.count += 1;
    else groups.push({ label: 'The opening', start: i, count: 1 });
  });
  return groups;
}

/** The chapters as runs of their observations, for the progress bar while exploring. */
export function chapterGroups(chapters: ChapterView[]): ProgressGroup[] {
  let start = 0;
  return chapters.map((c) => {
    const group = { label: c.title, start, count: c.observations.length };
    start += c.observations.length;
    return group;
  });
}
