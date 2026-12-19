// The picture's rules, pure: how each care, told claim and lesson stands, what it does, and
// who hears it. `index.ts` reads the stores; nothing here reads anything, so every rule is a
// table row in test/picture.test.ts.
import { READER_GROUPS, type Claim, type RelationGroup } from '@uuli/contract';
import type {
  HoldWindow,
  OrderBoost,
  OrderCare,
  OrderInputs,
  OrderItem,
  OrderWindow
} from '#lib/keepers/order-types.ts';
import { sayCare, USE_AT } from '../cares/level.ts';
import { nameKey } from '../life/match-names.ts';
import type { Care } from '../cares/store.ts';
import type { Lesson, LessonKind } from '../lessons/index.ts';
import { RULE_AT } from '../lessons/rule.ts';
import { subjectWords } from '../reads/rules.ts';
import { markGuess } from './guess.ts';
import type {
  Audience,
  Effect,
  Hears,
  Heard,
  Picture,
  PictureLine,
  Speak,
  Standing
} from './types.ts';

/** Who hears which lines: both hear every standing, guesses marked. */
export const HEARD: Record<Hears, readonly Standing[]> = {
  inside: ['said', 'confirmed', 'heard', 'sure'],
  connected: ['said', 'confirmed', 'sure', 'heard']
};

/** Only what the user said or confirmed holds work back; a guess never does. */
const HOLDS: readonly Standing[] = ['said', 'confirmed'];

/** What the order acts on: what the user said or confirmed, and Uuli's sure guesses. */
const ACTS: readonly Standing[] = ['said', 'confirmed', 'sure'];

const firstName = (name: string) => name.trim().split(/\s+/)[0].toLowerCase();
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** The care-line rule's suffix and prefix around a topic, so a topic's words are its own. */
const WORK_TOPIC = / is a big part of your work right now$/;
const JOYS_TOPIC = /^You make time for /;
/** A family care's statement ends this way (`peopleCares`). */
const FAMILY = /comes first$/;

const PROTECTED_WORDS =
  /\b(free|yours|mine|off|family|protected|for (me|myself|us|family|the kids))\b/i;
const NO_WORK_AFTER = /\bno (work|meetings) (after|past) \d/i;
const NEGATED = /\b(not|never)\b|n't\b/i;

/** The stretch of time a line keeps from work. Cases: test/picture.test.ts. */
export function windowOf(text: string): HoldWindow | null {
  if (NEGATED.test(text)) return null;
  if (NO_WORK_AFTER.test(text)) return 'evenings';
  if (!PROTECTED_WORDS.test(text)) return null;
  if (/\bevenings\b/i.test(text)) return 'evenings';
  if (/\bweekends\b/i.test(text)) return 'weekends';
  return null;
}

/** A care's windows: the two time cares by id, any other by its words. */
function protectOf(id: string, text: string): Effect[] {
  const window =
    id === 'time:evenings' ? 'evenings' : id === 'time:weekends' ? 'weekends' : windowOf(text);
  return window ? [{ kind: 'protect', window }] : [];
}

/**
 * A line's short name for a why line: a person care's tie, a topic care's topic, else its text. A
 * person care in the user's own words has none: Uuli's tie ("you stay in touch") was not right.
 */
function shortOf(line: PictureLine): string {
  const person = line.effects.some((e) => e.kind === 'person');
  const short = person
    ? line.words
      ? ''
      : FAMILY.test(line.statement)
        ? 'comes first'
        : line.id.startsWith('people:touch')
          ? 'you stay in touch'
          : ''
    : line.text.replace(WORK_TOPIC, '').replace(JOYS_TOPIC, '');
  return cut(short, 40);
}

/** How a care stands, or null when Uuli only asks about it, keeps watching or was told no. */
function careStanding(c: Care): Standing | null {
  if (c.status === 'declined') return null;
  if (c.by === 'you') return 'said';
  // A preference is the user's own answers, so it is theirs whatever its score.
  if (c.by === 'questions') return c.status === 'adjusted' ? 'confirmed' : 'said';
  if (c.status === 'confirmed' || c.status === 'adjusted') return 'confirmed';
  return c.score >= USE_AT ? 'sure' : null;
}

/** What a care does: a person shows through, a topic shows through, a stretch of time is kept. */
function careEffects(c: Care, text: string, statement: string): Effect[] {
  if (c.area === 'people' && c.who) {
    const confirmed = c.status === 'confirmed' || c.status === 'adjusted';
    // A confirmed quick-answer care is the yes to "Should messages from them always reach you?".
    const through =
      FAMILY.test(statement) ||
      c.id.startsWith('people:touch') ||
      (confirmed && c.id.startsWith('people:quick'));
    return [{ kind: 'person', who: c.who, through }];
  }
  if ((c.area === 'work' || c.area === 'joys') && !c.who) {
    const words = subjectWords(text.replace(WORK_TOPIC, '').replace(JOYS_TOPIC, ''));
    if (words.length) return [{ kind: 'topic', words, through: c.area === 'joys' }];
  }
  return protectOf(c.id, text);
}

/** A care as a picture line, or null when it gives none (declined, asking, watching). */
export function careLine(c: Care): PictureLine | null {
  const standing = careStanding(c);
  if (!standing) return null;
  const preference = c.by === 'questions';
  const text = sayCare(c);
  const line: PictureLine = {
    id: c.id,
    source: preference ? 'preference' : 'care',
    standing,
    section: 'cares',
    text,
    statement: c.statement,
    words: c.your_words,
    quoted: false,
    vector: null,
    who: c.who,
    short: '',
    since: c.found,
    // A preference only says how Uuli works with them: it touches no list item.
    effects: preference ? [] : careEffects(c, text, c.statement)
  };
  return { ...line, short: shortOf(line) };
}

/** The cares section alone, for callers that read told claims separately. */
export function carePicture(cares: Care[]): Picture {
  return { lines: cares.map(careLine).filter((l): l is PictureLine => l !== null) };
}

/**
 * A line the user told Uuli or a chat learned, as it stands in the truth layer, as a picture line.
 * The user's own word is `said`; a learned line they made their own with "That's me" is
 * `confirmed`; a learned line is Uuli's guess, `heard`, in their quote when it keeps one.
 */
export function claimLine(c: Claim, learnedBy: string): PictureLine {
  const learned = c.source === learnedBy;
  const mine = c.receipts.some((r) => r.detail === 'learned');
  const standing: Standing = learned ? 'heard' : mine ? 'confirmed' : 'said';
  const words = c.words?.trim() || null;
  const text = words ?? c.text;
  return {
    id: c.id,
    source: learned || mine ? 'learned' : 'told',
    standing,
    section: 'told',
    text,
    statement: c.text,
    words,
    quoted: learned && words !== null,
    vector: null,
    who: null,
    short: cut(text, 40),
    since: c.saidAt,
    effects: protectOf(c.id, text),
    claim: c
  };
}

/** What each kind of lesson does, or null for a kind that gives no picture line. */
export const LESSON_EFFECTS: Record<LessonKind, ((l: Lesson) => Effect[]) | null> = {
  voice: (l) =>
    l.effect.voice ? [{ kind: 'voice', rule: l.effect.voice, who: l.effect.who }] : [],
  order: (l) => [
    {
      kind: 'boost',
      by: (l.effect.boost ?? 0) * (l.count >= RULE_AT ? 2 : 1),
      ...(l.effect.who ? { who: l.effect.who } : {}),
      ...(l.effect.care ? { care: l.effect.care } : {})
    }
  ],
  close: (l) =>
    l.effect.kind ? [{ kind: 'close-check', itemKind: l.effect.kind, who: l.effect.who }] : [],
  question: null,
  reaction: null
};

/** An active lesson as a picture line: Uuli's sure guess from what the user did. */
export function lessonLine(l: Lesson): PictureLine | null {
  const effectsOf = LESSON_EFFECTS[l.kind];
  if (!effectsOf || l.status !== 'active') return null;
  return {
    id: l.id,
    source: 'lesson',
    standing: 'sure',
    section: l.kind === 'voice' ? 'voice' : null,
    text: l.text,
    statement: l.text,
    words: null,
    quoted: false,
    vector: null,
    who: l.effect.who ?? null,
    short: cut(l.text, 40),
    since: l.at,
    effects: effectsOf(l)
  };
}

/** Text that is not part of a word: a name matches only where it stands as a whole word. */
const NOT_IN_WORD = '[\\p{L}\\p{N}_]';
/** Any of the names as a whole word, in any case: "sam" and "SAM" are Sam. */
const asWord = (names: string[]) =>
  new RegExp(
    `(?<!${NOT_IN_WORD})(?:${names.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?!${NOT_IN_WORD})`,
    'giu'
  );

/**
 * A line about one person as it leaves (`speak` null where names may go). With names kept back,
 * every part of the full name goes too, in any case: it hides rather than leaks. A name is shared
 * only when `speak`'s answer holds the full name as a whole word (a role may hold a part).
 */
export function nameOut(text: string, who: string | null, speak: Speak | null): string {
  const name = who?.trim();
  if (!speak || !name) return text;
  const said = speak(name);
  const sharing = said !== undefined && asWord([name]).test(said);
  if (sharing) return text.replace(asWord([name]), () => said);
  const parts = name.split(/\s+/).filter((p) => p !== name);
  // The full name comes first in the pattern, so it is one stand-in, not one per part.
  return text.replace(asWord([name, ...parts]), () => said ?? 'someone close to them');
}

/**
 * The lines an audience hears, in the picture's order: told and cares through `markGuess`, people
 * named as it may hear, and the voice rules. Words and statement stay unchanged for the gate. A
 * quoted line skips the mark on Uuli's own prompts only; the connected AI hears it marked.
 */
export function linesFor(
  p: Picture,
  a: Audience
): { told: Heard[]; cares: Heard[]; voice: { rule: string; who: string | null }[] } {
  const out = {
    told: [] as Heard[],
    cares: [] as Heard[],
    voice: [] as { rule: string; who: string | null }[]
  };
  for (const line of p.lines) {
    if (!HEARD[a.hears].includes(line.standing) || !line.section) continue;
    if (line.section === 'voice') {
      for (const e of line.effects)
        if (e.kind === 'voice') out.voice.push({ rule: e.rule, who: e.who ?? null });
      continue;
    }
    const named = nameOut(line.text, line.who, a.speak);
    const theirs = a.hears === 'inside' && line.quoted;
    const text = theirs ? named : markGuess({ text: named, standing: line.standing });
    out[line.section].push({ ...line, text });
  }
  return out;
}

/** A draft's reader as the voice rules compare them: by id, else by a whole name as stored. */
export interface VoiceReader {
  id: string | null;
  /** Their names as the one matcher gave them, whole. */
  names: readonly string[];
  /** The group their relation slot puts them in. */
  group: RelationGroup | null;
}

/**
 * The voice rules for a draft to `reader`: every rule for anyone; a group's ("family", one of the
 * closed list) when the reader's relation slot puts them in it; a person's when `idOf` gives the
 * rule's person the reader's id, else when a whole name is the same. A draft to no one gets only
 * the rules for anyone.
 */
export function voiceRules(
  voice: { rule: string; who: string | null }[],
  reader: VoiceReader | null,
  idOf: (who: string) => string | null = () => null
): string[] {
  return voice
    .filter((v) => {
      if (v.who === null) return true;
      if (!reader) return false;
      if ((READER_GROUPS as readonly string[]).includes(v.who)) return reader.group === v.who;
      const id = idOf(v.who);
      if (id && reader.id) return id === reader.id;
      return reader.names.some((n) => nameKey(n) === nameKey(v.who!));
    })
    .map((v) => v.rule);
}

/**
 * What the picture gives the order: windows (holding work back only when said or confirmed),
 * lifts and cares.
 */
export function orderInputs(p: Picture): OrderInputs {
  const windows: OrderWindow[] = [];
  const boosts: OrderBoost[] = [];
  const cares: OrderCare[] = [];
  for (const line of p.lines) {
    for (const e of line.effects) {
      if (e.kind === 'protect')
        windows.push({ window: e.window, holds: HOLDS.includes(line.standing), from: line.id });
      if (e.kind === 'boost' && ACTS.includes(line.standing))
        boosts.push({
          ...(e.care ? { care: e.care } : {}),
          ...(e.who ? { who: e.who } : {}),
          boost: e.by
        });
    }
    if (line.source === 'care' && ACTS.includes(line.standing))
      cares.push({
        id: line.id,
        short: line.short,
        text: line.text,
        confirmed: HOLDS.includes(line.standing),
        through: line.effects.some((e) => (e.kind === 'person' || e.kind === 'topic') && e.through)
      });
  }
  return { windows, boosts, cares };
}

/** The cares an item touches: by its person's first name, or a word shared with a care's topic. */
export function touches(
  item: Pick<OrderItem, 'id' | 'who' | 'title' | 'detail'>,
  p: Picture
): string[] {
  const words = new Set(subjectWords(`${item.title} ${item.detail ?? ''}`));
  const out = new Set<string>();
  for (const line of p.lines) {
    if (!ACTS.includes(line.standing)) continue;
    for (const e of line.effects) {
      const hit =
        (e.kind === 'person' && item.who !== null && firstName(e.who) === firstName(item.who)) ||
        (e.kind === 'topic' && e.words.some((w) => words.has(w)));
      if (hit) out.add(line.id);
    }
  }
  return [...out];
}
