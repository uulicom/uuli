// The shapes of what leaves the Mac: every exit, its policy, and the parts a request is built from.
import type { AI_PURPOSES, LiveTool, McpTool } from '../ai/purposes.ts';
import type { Hears } from '../picture/types.ts';

/**
 * Every way out: each purpose of a call to an AI or ElevenLabs, each MCP tool, and each of the
 * read tools a chat's AI calls during the turn.
 */
export type Exit = keyof typeof AI_PURPOSES | `mcp:${McpTool}` | `live:${LiveTool}`;

export interface ExitPolicy {
  /** 'own': only Uuli's and the user's words may leave here, never what memory holds. */
  carries: 'data' | 'own';
  /**
   * 'as-noted' sends names as Uuli noted them. 'labels' says each person as their label, finding
   * them by full name in plain lines. 'labels-everywhere' (the MCP server) also finds a known
   * person by their first name alone, and inside fenced words, the user's own among them.
   */
  names: 'as-noted' | 'labels' | 'labels-everywhere';
  /** 'none' drops other people's words without counting them as held by a rule. */
  theirs: 'fence' | 'none';
  /** Which lines of the picture this exit may hear; null for an exit that carries none. */
  picture: Hears | null;
  /** May carry calendar titles while the Calendar switch is on. */
  calendar: boolean;
  /**
   * Passages others wrote: 'fence' sends them fenced, 'switch' only while "Let my AI read the full
   * text" is on, 'own' never. The user's own passages go wherever the exit carries data.
   */
  passages: 'fence' | 'switch' | 'own';
}

export interface OutboundLine {
  text: string;
  /** The uncut words a shortened `text` came from; the gate judges these when present. */
  whole?: string;
  handles?: string[];
  /** Words in `text` that are tokens by nature (a topic's keywords), judged as tokens. */
  tokens?: string[];
  vector?: number[] | null;
  people?: string[];
  /**
   * The user's own words (what they typed in this chat, what they told Uuli): the built-in
   * categories never hold them; their own rules and the secret check still do.
   */
  mine?: true;
}

/**
 * A passage Uuli keeps word for word, as one line: `[n] [head] words`. Its words keep every name as
 * written, on every exit. The user's own go as they are; anyone else's go fenced where the exit's
 * `passages` allows, else they are left out uncounted. `head` (its kind, title and date) is data:
 * judged, with people named as the exit names them, and "<who> wrote" added for a message.
 */
export interface PassagePart {
  passage: string;
  head?: string;
  /** The user's own words: a prompt, commit, search, sent message or saved thought of theirs. */
  mine: boolean;
  /** A message or chat alert. Someone else's loses links and long numbers, and is held when aimed at an AI. */
  message?: boolean;
  /** Who wrote a message; absent or null says "someone". */
  who?: string | null;
  /** Its number, for a chat's Used line. */
  n?: number;
  /** A file's text as a chat opened it (`live/`): its line breaks and indents are kept. */
  file?: true;
  chatAttachment?: true;
  /**
   * Text read from a page's own site (`live/pages.ts`): someone else's words that keep their lines,
   * links and numbers, held when aimed at an AI, as a message is.
   */
  web?: true;
}

/**
 * One part of a request. A block of `passages` goes with its heading while any passage leaves.
 * `passage` on someone's words: a kept passage's words, which leave where the exit's `passages`
 * allows and keep their names as written; `reading` also keeps its links and numbers (a document
 * or page) and is never held as aimed at an AI. `invite`: a calendar title someone else wrote, fenced when the gate
 * carries calendar, else dropped uncounted. `yours`: the user's own words from memory, fenced.
 * `agentBrief`: keep the full bounded chat assignment after masking and fencing.
 * Combined with `reading` for managed handoffs, retain patch whitespace inside the fence.
 */
export type Part =
  | string
  | { heading?: string; lines: (string | OutboundLine)[] }
  | { heading?: string; passages: PassagePart[] }
  | PassagePart
  | {
      theirs: string;
      who?: string;
      invite?: true;
      passage?: true;
      reading?: true;
      agentBrief?: true;
      /** A compact worker result for a tools-off parent summary. Keep masking inside its fence. */
      workerReceipt?: true;
    }
  | { yours: string; agentBrief?: true };
