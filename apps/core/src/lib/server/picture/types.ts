// The picture of the person: every line Uuli holds about the user, how sure it stands and what it
// does. Types live apart so the order, the gate and the readers share them.
import type { Claim } from '@uuli/contract';
import type { HoldWindow } from '#lib/keepers/order-types.ts';

/** How a line stands: the user's words, confirmed, Uuli's sure guess, or heard. */
export type Standing = 'said' | 'confirmed' | 'sure' | 'heard';

/** Which store a line came from. */
export type Source = 'care' | 'preference' | 'told' | 'learned' | 'lesson';

/** Named apart from recall's `Section`, which means something else. */
export type PictureSection = 'told' | 'cares' | 'voice';

/** Who hears the picture: Uuli's own prompts, or the AI the user connected. */
export type Hears = 'inside' | 'connected';

/** How an exit speaks a person's name, or undefined to leave the name out. */
export type Speak = (name: string) => string | undefined;

export interface Audience {
  hears: Hears;
  speak: Speak | null;
}

/** What a line does. A line with no effect only tells. */
export type Effect =
  /** `through`: shows through protected time. */
  | { kind: 'person'; who: string; through: boolean }
  | { kind: 'topic'; words: string[]; through: boolean }
  | { kind: 'protect'; window: HoldWindow }
  | { kind: 'boost'; by: number; who?: string; care?: string }
  | { kind: 'voice'; rule: string; who?: string }
  | { kind: 'close-check'; itemKind: string; who?: string };

export interface PictureLine {
  id: string;
  source: Source;
  standing: Standing;
  section: PictureSection | null;
  text: string;
  statement: string;
  words: string | null;
  /** The text is the user's own quote, word for word (`learnedWords`), not the AI's restatement. */
  quoted: boolean;
  vector: number[] | null;
  who: string | null;
  short: string;
  since: string;
  effects: Effect[];
  /** The told claim the line shows, for a told or learned line. */
  claim?: Claim;
}

/** A picture line as one audience hears it, text through `markGuess` (`linesFor`). */
export type Heard = PictureLine;

export interface Picture {
  lines: PictureLine[];
}
