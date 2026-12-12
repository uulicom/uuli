// A held thing is never missing, only unnamed. Where the rules hold a line from an AI, the AI gets
// a stand-in in its place: what kind of thing it is, when and how long, and a token new every call
// ("[private appointment P1-QXKV, Fri 11 Dec 8 to 10 AM]"). The token is mapped to the real words
// on this Mac only. When the answer comes back, each token becomes the real words where the
// reader may see them (the user's own screen) and the rule's neutral words elsewhere (a piece for
// someone the rule keeps it from). A code, a long number or a link masked in someone's words is a
// stand-in too, put back for the person. Decisions: docs/decisions/2026-12-07_held-never-missing.md,
// docs/decisions/2026-12-09_rules-are-topics-your-ai-applies.md,
// docs/decisions/2026-12-09_a-masked-number-comes-back-to-you.md.
import { randomInt } from 'node:crypto';
import type { Guardrail } from '@uuli/contract';
import { keptFrom, type Reader } from './audience.ts';

/** What kind of thing a stand-in stands for. */
export type HeldKind =
  | 'appointment'
  | 'message'
  | 'list item'
  | 'file'
  | 'page'
  | 'mail'
  | 'note'
  | 'code'
  | 'number'
  | 'link';

/** The category of a code, long number or link masked in someone's words (`Gate.mask`). */
export const MASKED = 'masked';

/** One held thing as this Mac keeps it for the call. */
export interface HeldThing {
  token: string;
  kind: HeldKind;
  /** When it is, as the stand-in says it: "Fri 11 Dec 8 to 10 AM". */
  when?: string;
  /** The real words, for the user's own screen: a title, or the line. */
  real: string;
  /** The rule that held it; null for a built-in category or a code. */
  rule: Guardrail | null;
  category: string;
  /**
   * A run masked in someone's words, by who sees its real words: everyone (a number), or only the
   * user's own screen (a code, a link), with neutral words in a piece for someone else.
   */
  shownTo?: 'all' | 'own';
}

/** The neutral words for each kind when the rule gives none. */
const NEUTRAL: Record<HeldKind, string> = {
  appointment: 'a private appointment',
  message: 'a private message',
  'list item': 'something private on your list',
  file: 'something private',
  page: 'something private',
  mail: 'a private email',
  note: 'something private',
  code: 'a code',
  number: 'a number',
  link: 'a link'
};

/** Letters a token's tag is made of: no 0, O, 1, I or L, so it reads back as written. */
const TAG_LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

/** A token as an AI may write it back. */
const TOKEN = /\bP(\d{1,3})-([A-HJ-KM-NP-Z2-9]{4})\b/g;

/** The rule an AI hears when this call has stand-ins. */
export const STAND_IN_RULE =
  "Some lines hold a stand-in in square brackets, such as [private appointment P1-QXKV, Fri 11 Dec 8 to 10 AM]: something real of theirs that their own settings keep from you, with its kind and its time. Treat it as real: plan around it, never call its time free, and flag a clash with it. Never guess what it is, and never ask them to tell you. Where you mean it, write its token alone (P1-QXKV) as a noun, with no article before it: Uuli writes the real words in its place on their own screen, and neutral words in a piece for someone it is kept from. In a piece for someone else, write a token only where the piece needs that something is there (a clash, a reason they cannot come). When they ask about the held thing itself, write its token and add nothing about it. Never tell them about tokens, stand-ins or swapping: those are Uuli's own workings, never words for them.";

/** The held things of one call, by token. */
export class StandIns {
  readonly #tag = Array.from({ length: 4 }, () => TAG_LETTERS[randomInt(TAG_LETTERS.length)]).join(
    ''
  );
  readonly #things = new Map<string, HeldThing>();
  /** The same real words held twice in one call share a token. */
  readonly #byReal = new Map<string, string>();

  /** How many stand-ins this call made. */
  get size(): number {
    return this.#things.size;
  }

  /** Every held thing, in the order made. */
  all(): HeldThing[] {
    return [...this.#things.values()];
  }

  /** The thing a token stands for, or undefined. */
  get(token: string): HeldThing | undefined {
    return this.#things.get(token);
  }

  /** A held thing's stand-in, made once per real words and kind. */
  add(held: Omit<HeldThing, 'token'>): string {
    const key = `${held.kind}\u0000${held.real}\u0000${held.when ?? ''}`;
    let token = this.#byReal.get(key);
    if (!token) {
      token = `P${this.#things.size + 1}-${this.#tag}`;
      this.#byReal.set(key, token);
      this.#things.set(token, { ...held, token });
    }
    return standInText(this.#things.get(token)!);
  }

  /** The words a token becomes for this reader: the real ones, or the rule's neutral ones. */
  wordsFor(thing: HeldThing, reader: Reader): string {
    if (thing.shownTo)
      return thing.shownTo === 'all' || reader.to === 'own' ? thing.real : neutralWords(thing);
    return keptFrom(thing.rule, reader) ? neutralWords(thing) : thing.real;
  }

  /**
   * The text with each token of this call in its final words for `reader`. Tokens of other calls
   * are left as they are, for the call that made them (`scrubTokens` ends any still there).
   */
  swap(text: string, reader: Reader): string {
    let out = text;
    for (const thing of this.#things.values()) {
      if (!out.includes(thing.token)) continue;
      const words = this.wordsFor(thing, reader);
      // Exactly the stand-in as Uuli wrote it, then the token alone: nothing around it is read.
      out = out.split(standInText(thing)).join(words).split(thing.token).join(words);
    }
    return out;
  }

  /**
   * The text as it is kept and shown at its last edge: each token in its words for `reader`, any
   * token left over as neutral words.
   */
  final(text: string, reader: Reader): string {
    return scrubTokens(this.swap(text, reader));
  }

  /**
   * As `swap`, for an answer still arriving: a stand-in or token being written at the end is held
   * back until it is whole, so no half token ever shows.
   */
  swapStream(text: string, reader: Reader): string {
    return this.swap(cutHalfToken(text), reader);
  }
}

/** The stand-in as the AI reads it. */
export function standInText(thing: Pick<HeldThing, 'kind' | 'when' | 'token'>): string {
  return `[private ${thing.kind} ${thing.token}${thing.when ? `, ${thing.when}` : ''}]`;
}

/** The neutral words for a held thing: its rule's own, else its kind's. */
export function neutralWords(thing: Pick<HeldThing, 'kind' | 'rule'>): string {
  return thing.rule?.standIn?.trim() || NEUTRAL[thing.kind];
}

/** A text ending in the middle of a stand-in or a token, cut back to before it. */
export function cutHalfToken(text: string): string {
  const open = text.lastIndexOf('[');
  if (
    open >= 0 &&
    !text.includes(']', open) &&
    /^\[(?:p|pr|pri|priv|priva|privat|private)\b/i.test(text.slice(open, open + 8))
  )
    return text.slice(0, open);
  return text.replace(/\bP\d{0,3}(?:-[A-Z0-9]{0,3})?$/, '');
}

/**
 * Any stand-in or token still in a text at its last edge (a draft, a send, a saved answer) as plain
 * neutral words, so no reader ever sees one.
 */
export function scrubTokens(text: string): string {
  return text
    .replace(
      /\[(?:private|held)\s+[a-z ]{2,20}\s+P\d{1,3}-[A-Z0-9]{4}\b[^\]\n]{0,80}\]/g,
      'something private'
    )
    .replace(TOKEN, 'something private');
}

/** Whether a text still holds a stand-in token. */
export const hasToken = (text: string): boolean => new RegExp(TOKEN.source).test(text);
