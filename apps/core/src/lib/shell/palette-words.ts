// The words Command K says around what it found: the dates beside rows, whether the typed words
// read as a question, the question "Ask Uuli about it" starts a chat with, and the held line.
import { dateWords, dayOf } from '@uuli/contract';
import type { FindAnswer, FindHit } from './find.ts';

const QUESTION_WORDS = new Set([
  'what',
  'whats',
  "what's",
  'when',
  'where',
  'who',
  'whom',
  'whose',
  'why',
  'how',
  'which',
  'did',
  'do',
  'does',
  'is',
  'are',
  'was',
  'were',
  'can',
  'could',
  'should',
  'would',
  'will',
  'have',
  'has',
  'tell',
  'help',
  'write',
  'draft',
  'plan',
  'remind',
  'summarise',
  'summarize'
]);

/**
 * Whether the words read as something to ask Uuli rather than a name to find: a question mark, a
 * question or request word first, or four words or more. Then Enter starts the chat.
 */
export function asksAQuestion(text: string): boolean {
  const t = text.trim();
  if (!t) return false;
  if (t.endsWith('?')) return true;
  const words = t.toLowerCase().split(/\s+/);
  return QUESTION_WORDS.has(words[0]) || words.length >= 4;
}

/** A short date in the one date style: "3 Dec" this year, "3 Dec 2025" another. */
export function shortWhen(iso: string, now = new Date()): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : dateWords(dayOf(d), now);
}

/** The day a hit names, for a question: "on Dec 3". */
const onDay = (h: FindHit): string => (h.at ? ` on ${shortWhen(h.at)}` : '');

/**
 * The question "Ask Uuli about it" starts a chat with: built from the name, the sender and the
 * day, never from someone else's words, so a chat reads those through recall, fenced.
 */
export function findQuestion(h: FindHit): string {
  switch (h.kind) {
    case 'file':
      return `What is in my file “${h.title}”?`;
    case 'page':
      return `What was on the page “${h.title}”?`;
    case 'message':
      return h.mine
        ? `What did I write in my message${onDay(h)}?`
        : `What did ${h.who ?? 'they'} say in their message${onDay(h)}?`;
    case 'mail':
      return h.mine
        ? `What did I write in my mail${onDay(h)}?`
        : `What did the mail from ${h.who ?? 'them'}${onDay(h)} say?`;
    default:
      return `Tell me about ${h.title}.`;
  }
}

/** What the guard kept off the screen, in counts: "Not shown: 2 by your rules." */
export function heldWords(held: FindAnswer['held']): string | null {
  const parts = [
    held.rules ? `${held.rules} by your rules` : null,
    held.secrets
      ? `${held.secrets} that ${held.secrets === 1 ? 'looks like a secret' : 'look like secrets'}`
      : null
  ].filter(Boolean);
  return parts.length ? `Not shown: ${parts.join(' and ')}.` : null;
}
