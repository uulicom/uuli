// Uuli's ideas as the page and the server both see them. No Svelte, no server imports.
// docs/decisions/2026-12-10_uuli-suggests-what-it-could-do-next.md

/** A chat's context when it was started from an idea: `idea:<id>`. Its first line is not typed. */
export const IDEA_CONTEXT = 'idea:';
export const MAKE_IDEA_CONTEXT = `${IDEA_CONTEXT}make:`;

/** A Make idea can only produce one of these pieces in a chat. */
export const MAKE_PIECES = [
  'reply',
  'post',
  'outline',
  'brief',
  'plan',
  'checklist',
  'brainstorm'
] as const;
export type MakePiece = (typeof MAKE_PIECES)[number];

/** Where an idea starts: a chat with its first line, or one of Uuli's own screens. */
export const IDEA_KINDS = ['chat', 'make', 'organize', 'people', 'buckets', 'defender'] as const;
export type IdeaKind = (typeof IDEA_KINDS)[number];

/**
 * The switches an idea may need, by the words Settings shows them with. Starting such an idea turns
 * its switch on, on the user's click, with Undo; the writes switch needs the reads one.
 */
export const IDEA_SWITCHES = {
  'Let Uuli open files when you ask': 'liveReads',
  'Let Uuli change files when you ask': 'liveWrites'
} as const;
export type IdeaSwitch = (typeof IDEA_SWITCHES)[keyof typeof IDEA_SWITCHES];

/** How the user answered an idea: never offered again. Not now is `later`, for a week. */
export type AsideHow = 'not-for-me' | 'sorted' | 'started';

/** An idea as Home shows it. */
export interface IdeaView {
  /** Stable across looks for the same title, so a set-aside idea stays set aside. */
  id: string;
  title: string;
  /** The start button's words: "Draft the brief". */
  button: string;
  /** Why now, from the lines it cites. */
  why: string;
  /** What Uuli makes and where it goes. */
  does: string;
  /** The one number or date that makes it theirs, said big on the card. */
  fact?: { value: string; label: string };
  start:
    | { kind: 'make'; piece: MakePiece; ask: string }
    | { kind: 'chat'; ask: string }
    | { kind: Exclude<IdeaKind, 'make' | 'chat'> };
  /** Switches it needs that are off. */
  needs: IdeaSwitch[];
  /** The same switches in Settings' words. */
  needsSaid: string[];
  /** The part of their life it belongs to, by name. */
  bucket?: string;
  /** Open list items it helps with, by id. */
  items: string[];
  minutes?: number;
  /** Uuli's guess: the card asks it. */
  guess: boolean;
}

export interface IdeasView {
  ideas: IdeaView[];
  /** When the latest look was taken; null before the first. */
  at: string | null;
  /** A look is under way. */
  looking: boolean;
  /** No AI is picked: no look can be taken. */
  noAi: boolean;
}
