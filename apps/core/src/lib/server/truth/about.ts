// What a claim Uuli forms is about, by id, taken from the evidence it rests on and never from its
// words (docs/decisions/2026-12-07_one-truth-layer.md). A prompt's evidence lines carry short tags
// ([P1], [R2]); the AI cites the tags a line of its own rests on; code maps them back to ids. Each
// id stays the same from run to run: a person by their node, a project by its name, a topic by the
// topic it continues, an activity by the word the evidence keeps, a routine by its calendar series.
// "Still right?" and the Mirror read these ids, so a correction reaches every claim on the same thing.
import type { Claim, ClaimId, ClaimSource, SubjectId } from '@uuli/contract';
import { memory, slug } from '@uuli/memory';
import { isSubject } from './slots.ts';

/** Something the user does or did, named by the word its evidence keeps ("pottery"). */
export const activityOf = (key: string): SubjectId | null => {
  const s = slug(key);
  return s ? `activity:${s}` : null;
};

/** A project, by its own name: the same id the thing node for it takes (`e:<slug>`). */
export const projectOf = (name: string): SubjectId | null => {
  const s = slug(name);
  return s ? `e:${s}` : null;
};

/** A repeating calendar event, and the routine it stands for. */
export const seriesOf = (series: string): SubjectId[] => {
  const s = slug(series);
  return s ? [`series:${series}`, `routine:${s}`] : [];
};

/** How a topic node is named in `about` until it is read as the topic's own subject. */
const TOPIC_NODE = 't:';

/**
 * Short tags for the ids a prompt's evidence lines stand for. The same ids under one prefix keep
 * one tag; `ids` is what the AI's citations are read against.
 */
export class Cites {
  readonly ids: Record<string, string[]> = {};
  private byKey = new Map<string, string>();
  private counts = new Map<string, number>();

  /** The tag for these ids, as "[P1]", or "" when none is an id Uuli can name. */
  tag(prefix: string, ids: readonly (string | null | undefined)[]): string {
    const list = [...new Set(ids.filter((s): s is string => !!s && isAbout(s)))];
    if (!list.length) return '';
    const key = `${prefix}|${list.join(' ')}`;
    let tag = this.byKey.get(key);
    if (!tag) {
      const n = (this.counts.get(prefix) ?? 0) + 1;
      this.counts.set(prefix, n);
      tag = `${prefix}${n}`;
      this.byKey.set(key, tag);
      this.ids[tag] = list;
    }
    return `[${tag}]`;
  }
}

/** Whether `s` may stand in `about`: a subject id, or a topic node read later. */
const isAbout = (s: string): boolean =>
  (s.startsWith(TOPIC_NODE) && s.length > TOPIC_NODE.length) || (isSubject(s) && s !== 'self');

/**
 * The ids behind the tags an AI cited ("P1", "[P1]", " p1 "), in the order cited. A tag the prompt
 * never gave names nothing.
 */
export function idsOfTags(
  cites: Readonly<Record<string, readonly string[]>> | undefined,
  tags: readonly unknown[] | undefined
): string[] {
  if (!cites || !tags?.length) return [];
  const out: string[] = [];
  for (const t of tags) {
    if (typeof t !== 'string') continue;
    const tag = t.replace(/[[\]\s]/g, '').toUpperCase();
    for (const id of cites[tag] ?? []) if (!out.includes(id)) out.push(id);
  }
  return out;
}

/**
 * The topics an AI cited by the ids a summary prints ("id topic-3f2a"), as topic nodes. Only a
 * topic the summary gave counts.
 */
export function topicNodes(cited: readonly unknown[] | undefined, known: ReadonlySet<string>) {
  const out: string[] = [];
  for (const c of cited ?? []) {
    if (typeof c !== 'string') continue;
    const id = c
      .trim()
      .replace(/^id\s+/i, '')
      .replace(/^t:/, '');
    if (known.has(id) && !out.includes(`${TOPIC_NODE}${id}`)) out.push(`${TOPIC_NODE}${id}`);
  }
  return out;
}

/**
 * `about` as a claim keeps it: a topic node becomes the topic's own subject (`topic:<id>`, the
 * topic its topics pass continued, kept on the node as `facts.topic`), so it holds across runs
 * while the node's id changes. Anything not an id is dropped, and `self` never counts.
 */
export async function stableAbout(ids: readonly string[] | undefined): Promise<SubjectId[]> {
  const list = [...new Set(ids ?? [])];
  const nodes = list.filter((s) => s.startsWith(TOPIC_NODE));
  const topicOf = new Map<string, string>();
  if (nodes.length) {
    const r = await (
      await memory()
    ).db.query<{ id: string; topic: string | null }>(
      `select id, facts->>'topic' as topic from nodes where id = any($1) and type = 'topic'`,
      [nodes]
    );
    for (const n of r.rows) if (n.topic) topicOf.set(n.id, n.topic);
  }
  const out: SubjectId[] = [];
  for (const s of list) {
    const id = s.startsWith(TOPIC_NODE) ? (topicOf.has(s) ? `topic:${topicOf.get(s)}` : null) : s;
    if (id && id !== 'self' && isSubject(id) && !out.includes(id)) out.push(id);
  }
  return out;
}

/** The ids a claim is about besides `self`: its subject and `about`. */
export const idsOf = (c: Pick<Claim, 'subject' | 'about'>): string[] =>
  [...new Set([c.subject, ...c.about])].filter((s) => s !== 'self');

/** How many ids two claims share, `self` never counted. */
export const shared = (
  a: Pick<Claim, 'subject' | 'about'>,
  ids: ReadonlySet<string> | readonly string[]
): number => {
  const set = ids instanceof Set ? ids : new Set(ids);
  return idsOf(a).filter((s) => set.has(s)).length;
};

/**
 * What built text rests on and is about, by id: it is about the ids its evidence names and what the
 * claims it cites are about; it rests on those claims and on every standing prose line of `source`
 * about one of those ids, so a correction to any of them makes it stale (early, never late).
 */
export async function groundOn(
  cited: readonly string[],
  ids: readonly string[],
  source: ClaimSource
): Promise<{ about: SubjectId[]; restsOn: ClaimId[] }> {
  const mem = await memory();
  const held = cited.length ? await mem.claims({ ids: [...cited] }) : [];
  const about = await stableAbout([...ids, ...held.flatMap((c) => c.about)]);
  const near = about.length
    ? (
        await mem.claims({
          touching: about,
          sources: [source],
          statuses: ['standing'],
          slots: [null]
        })
      ).filter(
        (c) =>
          !c.handle?.startsWith('headline:') &&
          c.about.some((id) => about.includes(id as SubjectId))
      )
    : [];
  return {
    about,
    restsOn: [...new Set([...(cited as ClaimId[]), ...near.map((c) => c.id)])]
  };
}
