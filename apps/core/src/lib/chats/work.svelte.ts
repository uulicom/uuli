// What a chat changed and may change, as the page shows it. Each answer's change sets come with
// the answer, in the chat read (`/api/chats/<id>`, each message's `sets`), so a card draws from the
// read that gave its answer. The work session and the repos offered for one come from
// `/api/chats/<id>/work`. Tiles for the same chat share one session.
// docs/decisions/2026-12-07_uuli-writes-on-the-mac.md
import { chats } from './store.svelte.ts';
import { mergeEndingSnapshot, mergeWorkView } from './end-session.ts';
import type { EndReview, Removal } from '../end-review.ts';

export interface WorkDiffLine {
  op: ' ' | '+' | '-' | '…';
  text: string;
}

export interface WorkItem {
  at?: string;
  allowSessionSaving?: boolean;
  /** Native output grants no Uuli commit permission or Undo step. */
  previewOnly?: true;
  dirty?: boolean;
  id: string;
  kind: 'edit' | 'write' | 'create' | 'delete' | 'move' | 'command' | 'check' | 'commit';
  path?: string;
  to?: string;
  shown: string;
  toShown?: string;
  state: 'waiting' | 'applied' | 'skipped' | 'undone' | 'discarded' | 'failed';
  why?: string;
  note?: string;
  revisions?: number;
  added: number;
  removed: number;
  command?: string;
  code?: number | null;
  seconds?: number;
  timedOut?: boolean;
  changed?: string[];
  sha?: string;
  /** The file is not text: no line counts and no diff. */
  binary?: boolean;
  picture?: boolean;
  media?: { type: 'image' | 'audio' | 'video' | 'pdf' | 'html'; revision: string };
  /** A document Uuli made, and the Markdown it came from. */
  doc?: { name: string; bytes: number; pages?: number; detail?: string };
  source?: string;
  /** What the card may offer: open the file and show it in Finder, only show it, or nothing. */
  browser?: boolean;
  opens?: 'open' | 'show' | null;
  /** The folder this change waits for the user's Yes to, before Apply. */
  folder?: string;
  diff: WorkDiffLine[];
}

export interface WorkSet {
  checksWaiting?: number;
  sessionId?: string;
  partial?: boolean;
  id: string;
  message: string | null;
  at: string;
  mode: 'ask' | 'session';
  code?: string;
  expired?: boolean;
  /** "Let Uuli save in <folder>?": the folders its changes wait for a Yes to. */
  asks?: { path: string; shown: string }[];
  items: WorkItem[];
}

export type EndChoiceId = 'keep' | 'trash' | 'permanent';

export interface WorkSession {
  freshBase?: 'main' | 'local' | 'head';
  base?: string;
  absolutePath?: string;
  native?: string;
  services?: { name: string; status: string }[];
  id: string;
  isolated: boolean;
  cleanup?: Removal;
  endReview?: EndReview;
  requestId?: string;
  grant?: { kind: 'commandsFine' | 'fetchesFine' | 'commitsFine'; answerId: string };
  connectors?: boolean;
  commandsFine: boolean;
  fileSaving?: 'default' | 'auto' | 'review';
  folder: string;
  ends: string;
  developerSession?: boolean;
  checks: string[];
  commitsFine: string | null;
  /** When the user allowed package downloads in this session, and whether the switch allows them. */
  fetchesFine: string | null;
  fetches: boolean;
  commands: boolean;
  branch: string;
  files: string[];
  review: string;
  excluded: number;
  exclusions: { reason: string; paths: string[]; selectable: boolean }[];
  unavailable: boolean;
  blocked: boolean;
}

export type WorkOffer = {
  chat: string;
  tips?: { local?: string; main?: string };
  preferredBranch?: string;
  previews?: boolean;
  purpose?: import('./checkout.ts').PreviewPurpose;
  mode?: import('./models.ts').ChatMode;
  downloads?: boolean;
  requestId?: string;
  answerId?: string;
  base: 'main' | 'local' | 'head';
  path: string;
  shown: string;
  isolated: boolean;
  resume: string | null;
  resumeSettled?: boolean;
  resumeUnavailable?: string;
};
export interface WorkView {
  session: WorkSession | null;
  offers: WorkOffer[];
  project: WorkOffer | null;
}

class Work {
  chat = $state('');
  view = $state<WorkView | null>(null);
  /** The chat whose last read of its work failed: its bar says so, with Try again. */
  failed = $state<string | null>(null);
  #asked = 0;
  #endingAsked = 0;

  /**
   * Reads the chat's work session and offers again. Only the last read asked for lands, so an older
   * answer that arrives late never replaces a newer one. A failed read keeps what it had and says so
   * (`failed`). Ending reviews (`ending=true`) return the landed view and preserve their snapshot
   * across background refreshes for the same session.
   */
  async load(chat: string, ending = false): Promise<WorkView | null> {
    const n = ++this.#asked;
    const e = ending ? ++this.#endingAsked : 0;
    let v: WorkView | null = null;
    try {
      const r = await fetch(
        `/api/chats/${encodeURIComponent(chat)}/work${ending ? '?ending=1' : ''}`
      );
      if (r.ok) v = (await r.json()) as WorkView;
    } catch (err) {
      console.error('uuli: could not read what this chat changed', err);
    }
    if (!v) {
      if (n === this.#asked) this.failed = chat;
      return null;
    }
    if (ending) {
      if (e !== this.#endingAsked) return null;
      if (n === this.#asked) {
        this.take(chat, v, true);
        return this.view;
      }
      if (this.chat !== chat) return null;
      const merged = mergeEndingSnapshot(this.view, v);
      if (!merged) return null;
      this.view = merged;
      this.failed = null;
      return this.view;
    }
    if (n !== this.#asked) return null;
    this.take(chat, v, false);
    return this.view;
  }

  /** The work view a change gave back: no second read. */
  take(chat: string, v: WorkView, ending = false): void {
    ++this.#asked;
    const sessionChanged =
      (this.chat !== '' && this.chat !== chat) ||
      (this.view?.session?.id !== undefined && this.view.session.id !== v.session?.id);
    if (!ending && sessionChanged) ++this.#endingAsked;
    const next = mergeWorkView(this.chat, this.view, chat, v, ending);
    this.chat = chat;
    this.view = next;
    this.failed = null;
  }

  /** The sets an answer made, as the chat read gave them with the answer. */
  setsFor(chat: string, message: string): WorkSet[] {
    const line = chats.lines[chat]?.find((l) => l.id === message) as
      { sets?: WorkSet[] } | undefined;
    return line?.sets ?? [];
  }
}

// Each open chat owns its own request sequence. Closing a second view of the
// same chat must not invalidate an in-flight session read in the first.
const sessions = new Map<string, Work>();
export function workFor(chat: string) {
  let state = sessions.get(chat);
  if (!state) sessions.set(chat, (state = new Work()));
  return state;
}
export function releaseWork(chat: string) {
  sessions.delete(chat);
}
export function refreshWork(chat: string) {
  return sessions.get(chat)?.load(chat);
}
