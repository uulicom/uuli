// The page's calls to Uuli's core. Everything is on 127.0.0.1.
import { screenSignal } from './screen-signal.ts';
import { readAttachmentIssues, type AttachmentIssue } from './chats/attachments.ts';
import type {
  AccessChoice,
  Confidence,
  LineStatus,
  DetectedAgent,
  EgressEntry,
  Guardrail,
  Reveal,
  RunEvent,
  SourceKind
} from '@uuli/contract';
import type { EgressTotal } from '@uuli/memory';
// Types only: erased at build, so the page loads nothing from the server.
import type { MarkDone } from '#lib/server/corrections.ts';
import type { ToldRow } from '#lib/server/learned.ts';
import type { VoiceChoice } from '#lib/server/voice.ts';
import type { AiReads } from '#lib/switches.ts';
import type { MailState } from '#lib/cannot-see.ts';

export type { Learned, ToldRow } from '#lib/server/learned.ts';

export interface SourceInfo {
  kind: SourceKind;
  label: string;
  reads: string;
  needsPrompt: boolean;
}

export interface ProviderProgress {
  ok: boolean;
  message: string;
  pending?: string;
  signInUrl?: string;
  signedOut?: boolean;
  loginCommand?: string;
}

export type WelcomeAgent = Omit<DetectedAgent, 'profiles'> & {
  install?: boolean;
  installing?: string;
  profiles: (DetectedAgent['profiles'][number] & {
    connected: boolean;
    setup?: string;
    issue?: { revision?: string };
    primary: boolean;
    transcriptBytes: number;
  })[];
};

export interface SourcesAnswer {
  sources: SourceInfo[];
  agents: DetectedAgent[];
  folders: {
    name: string;
    path: string;
    kind: 'everyday' | 'code';
    repos?: number;
    redirected?: boolean;
  }[];
  saved: AccessChoice | null;
  /** The saved AI's login as its choice in Settings names it: set exactly when `saved` has an AI. */
  savedLogin: string | null;
  models: { embeddings: boolean; whisper: boolean };
}

/** One row of "What Uuli has read": a source and what the log, the day and writing hold from it. */
export interface ReadSource {
  id: SourceKind;
  label: string;
  reads: string;
  events: number;
  moments: number;
  /** Pieces of the user's own writing from this source, kept with "Let my AI study how I write". */
  writing: number;
  /**
   * The number the row shows: everything held from the source, or for the calendar, which logs
   * its whole window again on each read, the events its last read found.
   */
  count: number;
  /**
   * When Uuli last finished reading it, or null when it has not since it was last forgotten. For
   * the calendar, the time of the read its count is from.
   */
  last: string | null;
  /**
   * What the user should know about how it was read, one sentence each: for Messages, a chat app or
   * Contacts refused, failed or giving nothing while another read ("Messages couldn't be read: it
   * needs Full Disk Access."). Absent when all is well.
   */
  notes?: string[];
}

/** Rows per page of "What left this Mac": a shorter page means there are no older rows. */
export const EGRESS_PAGE = 50;

/** One row of "What left this Mac": a ledger row, with what it was for and where it went in words. */
export interface EgressRow extends EgressEntry {
  label: string;
  toLabel: string;
}

/** "What left this Mac": how long rows are kept, the last seven days per AI, and a page of rows. */
export interface EgressAnswer {
  keepDays: number;
  week: EgressTotal[];
  rows: EgressRow[];
}

/** One insight of the Mirror's latest look: the line it became, with its status. */
export interface MirrorInsight {
  id: string;
  claim: string;
  evidence: { source: string; detail: string }[];
  because: string;
  confidence: Confidence;
  /** A low-confidence insight is asked, not stated. */
  question?: string;
  status: LineStatus;
  /** What the user told Uuli in its place. */
  yourWords?: string;
  /** The claim it is kept as, so "That's wrong" binds by id. */
  claimId?: string;
}

/** The Mirror: the latest look, and every insight the user said is not them, from any look. */
export interface MirrorView {
  insights: MirrorInsight[];
  /** `change` is what replaced it, for Reopen (Undo); null when it cannot be taken back. */
  corrected: { id: string; claim: string; yourWords?: string; change: number | null }[];
  /** When the latest look was taken; null before the first. */
  createdAt: string | null;
  /** How many things the user told Uuli after it, which the next look will hear. */
  toldSince: number;
}

/** "That's wrong" on a chat answer, with the user's words. */
export type AnswerCorrection = { message: string; action: 'answer'; words: string };

/** What the window says when the core refuses something the person pressed: a correction, a
 * list action, a care or a lesson, an answer to a question, or a People answer or note. */
export const CORRECTION_NOT_SAVED = 'That did not save. Try again.';

/** What a part of a screen says in place of what it shows when the core could not answer its read. */
export const READ_FAILED = 'Uuli could not read this just now. Try again in a moment.';

/** Pass the screen's lifetime to bound a page load. Other reads keep their own timing. */
export async function get<T>(path: string, screen?: AbortSignal): Promise<T> {
  const r = await fetch(path, screen && { signal: screenSignal(screen) });
  if (!r.ok) throw new Error(`${path}: ${r.status}`);
  return (await r.json()) as T;
}

/** A call that changes something. A refused answer throws, so the caller can say it did not save. */
export async function send<T>(
  path: string,
  method: string,
  body?: unknown,
  headers?: Record<string, string>,
  signal?: AbortSignal
): Promise<T> {
  const r = await fetch(path, {
    method,
    signal,
    headers:
      body && !(body instanceof FormData)
        ? { ...headers, 'content-type': 'application/json' }
        : headers,
    body: body instanceof FormData ? body : body ? JSON.stringify(body) : undefined
  });
  if (!r.ok)
    throw new Refused(
      path,
      r.status,
      body instanceof FormData && r.status === 415 ? await readAttachmentIssues(r) : undefined
    );
  return (await r.json()) as T;
}

/** A call the core refused, with its status, so a caller can tell why. */
export class Refused extends Error {
  name = 'Refused';
  readonly status: number;
  readonly issues?: AttachmentIssue[];
  constructor(path: string, status: number, issues?: AttachmentIssue[]) {
    super(`${path}: ${status}`);
    this.status = status;
    this.issues = issues;
  }
}

/** What the Breather, Command K and Settings change about noting the day. */
export type WatchChange =
  | { action: 'on' | 'off' | 'resume' }
  | { action: 'pause'; minutes: number | null }
  | { messages: boolean }
  | { calendar: boolean }
  | { mail: boolean }
  | { aiSort: boolean };

/** Some noted moments (a line or a group), or every moment in a stretch of the day. */
export type MomentsToForget = { ids: string[] } | { from: string; to: string };

/**
 * The core took the voice request, but the Keychain did not take the key or did not remove it.
 * Its own type, so Settings names the Keychain only when the Keychain was the cause.
 */
export class KeychainRefused extends Error {
  name = 'KeychainRefused';
}

export type RevealPosition = { run: string; beat: string };

export const api = {
  detectedAgents: (screen?: AbortSignal) => get<WelcomeAgent[]>('/api/sources?agents', screen),
  sources: (screen?: AbortSignal) => get<SourcesAnswer>('/api/sources', screen),
  /** `rebuilt` is set only with no reveal, on a Mac whose memory the core swap cleared. */
  revealChoice: (run: string, action: 'home' | 'dismiss') =>
    send<{ ok: boolean }>('/api/reveal', 'POST', { run, action }),
  latestReveal: (findings = false) =>
    get<{
      reveal: Reveal | null;
      rebuilt: string | null;
      resume?: RevealPosition;
      home?: { run: string; ready: boolean; findings?: string[] };
      running?: string;
    }>(findings ? '/api/reveal?findings' : '/api/reveal'),
  readSources: () =>
    get<{ sources: ReadSource[]; running: boolean; mail: MailState }>('/api/forget'),
  /** A page of the ledger, newest first; `before` is the last shown row's id. */
  egress: (before?: string) =>
    get<EgressAnswer>(`/api/egress${before ? `?before=${encodeURIComponent(before)}` : ''}`),
  forget: (source: SourceKind) =>
    send<{ ok: boolean; events: number; moments: number; writing: number }>('/api/forget', 'POST', {
      source
    }),
  /** "That's wrong" on an answer also answers `offer`: an open item its words say is done, or null. */
  correct: (c: AnswerCorrection) =>
    send<{ ok: boolean; offer?: MarkDone | null }>('/api/truth', 'POST', c),
  mirror: () =>
    get<{ mirror: MirrorView; limit?: import('./no-ai.ts').TextLimit | 'primary' }>('/api/mirror'),
  /** With `noteDay`, noting the day starts when the run is done: a separate choice at setup. */
  startRun: (choice: AccessChoice, opts: { noteDay?: boolean } = {}) =>
    send<{ id: string }>(`/api/run${opts.noteDay ? '?note=opt-in' : ''}`, 'POST', choice),
  /** The run's reveal stopped playing: the work the run held for it may start. */
  revealPlayed: () => send<{ ok: boolean }>('/api/run/played', 'POST', {}),
  guardrails: (screen?: AbortSignal) =>
    get<{ builtins: Guardrail[]; rules: Guardrail[] }>('/api/guardrails', screen),
  /**
   * Saves a rule (its topic, who it is kept from, who may still know, its stand-in and what may
   * still be said) or a topic's switch. `removed`: always 0 now; saving a rule deletes nothing.
   */
  saveGuardrail: (g: Partial<Guardrail>) =>
    send<{ ok: boolean; removed: number; guardrail?: Guardrail }>('/api/guardrails', 'POST', g),
  deleteGuardrail: (id: string) =>
    send<{ ok: boolean }>(`/api/guardrails?id=${encodeURIComponent(id)}`, 'DELETE'),
  search: (q: string) =>
    get<{
      hits: {
        id: string;
        type: string;
        label: string;
        text: string;
        bucket: string;
        source: string | null;
        score: number;
      }[];
    }>(`/api/search?q=${encodeURIComponent(q)}`),
  /** `keyInFile`: the AI app's settings file still holds Uuli's key, so Connect should run again. */
  connected: (cli: string, profile?: string) =>
    get<{ connected: boolean; keyInFile: boolean; message?: string; loginCommand?: string }>(
      `/api/connect?cli=${cli}${profile ? `&profile=${encodeURIComponent(profile)}` : ''}`
    ),
  connect: (agent: { cli: WelcomeAgent['cli']; profileDir?: string; interactive?: boolean }) =>
    send<ProviderProgress>('/api/connect', 'POST', agent),
  checkChatProfile: (agent: {
    cli: WelcomeAgent['cli'];
    profileDir?: string;
    interactive?: boolean;
  }) => send<ProviderProgress>('/api/connect', 'POST', { ...agent, action: 'check-chat' }),
  reconnect: (id: string, chat?: string) =>
    send<ProviderProgress>('/api/connect', 'POST', { action: 'reconnect', id, chat }),
  repairProfile: (cli: WelcomeAgent['cli'], profileDir: string, revision: string) =>
    send<{ ok: boolean }>('/api/connect', 'POST', {
      action: 'repair-profile',
      cli,
      profileDir,
      revision
    }),
  installProvider: (cli: WelcomeAgent['cli']) =>
    send<ProviderProgress>('/api/connect', 'POST', { action: 'install', cli }),
  providerProgress: (id: string, action: 'progress' | 'cancel' = 'progress') =>
    send<ProviderProgress>('/api/connect', 'POST', { action, id }),
  /** Whether Uuli learns from chats, and the rows of What you told Uuli. */
  learned: () =>
    get<{ mode: 'manual' | 'automatic' | 'ask'; on: boolean; rows: ToldRow[] }>('/api/learned'),
  /** With `removeAll`, every line Uuli learned from a chat goes, with its words. */
  setLearning: (change: { on: boolean; removeAll: boolean; ask?: boolean }) =>
    send<{ ok: boolean }>('/api/learned', 'POST', { action: 'switch', ...change }),
  /** "That's me": the AI the user connected may hear this learned line. `was` is what it was. */
  confirmLearned: (id: string) =>
    send<{ ok: boolean; was: LineStatus }>('/api/learned', 'POST', { action: 'confirm', id }),
  /** Undo on "That's me": the line goes back to what it was. A line confirmed before has none. */
  unconfirmLearned: (id: string, was: Exclude<LineStatus, 'confirmed'>) =>
    send<{ ok: boolean }>('/api/learned', 'POST', { action: 'unconfirm', id, was }),
  /** Remove: the lines and their words in the log. */
  removeTold: (ids: string[]) =>
    send<{ ok: boolean }>('/api/learned', 'POST', { action: 'remove', ids }),
  /** Edit: the new words are kept as the user's own in place of the line. */
  editTold: (id: string, words: string) =>
    send<{ ok: boolean }>('/api/learned', 'POST', { action: 'edit', id, words }),
  /** Undo on a chat's "Learned": only what that turn logged; a line taught before stays. */
  undoLearned: (events: string[]) =>
    send<{ ok: boolean }>('/api/learned', 'POST', { action: 'undo', events }),
  /** What Uuli reads besides the scan: Messages, the calendar, and what the user types to their AI. */
  reads: () => get<{ messages: boolean; calendar: boolean; ai: AiReads }>('/api/watch'),
  setAiReads: (level: AiReads) => send<{ ok: boolean }>('/api/watch', 'POST', { ai: level }),
  /** Noting the day on or off, a breather, or one of the watcher's switches. */
  setWatch: (change: WatchChange) => send<{ ok: boolean }>('/api/watch', 'POST', change),
  /** Your day's Discard, with the handle of its Undo. Saved through `itemSaves.discard`. */
  discardMoments: (what: MomentsToForget) =>
    send<{ ok: boolean; removed: number; undo: string | null }>('/api/moments', 'POST', what),
  /** Whether this chat taught something Uuli still holds. */
  chatTaught: (id: string) =>
    get<{ taught: boolean }>(`/api/chats/${encodeURIComponent(id)}/taught`).then((j) => j.taught),
  deleteChat: (id: string) =>
    send<{ ok: boolean }>(`/api/chats/${encodeURIComponent(id)}`, 'DELETE'),
  /**
   * A new voice, or the user's ElevenLabs key ('' removes it). It throws for a refused request,
   * and throws `KeychainRefused` when the core answered ok false because the Keychain did not take
   * the key or did not remove it: then the key the person meant to save is not there, or the one
   * they meant to remove still is.
   */
  setVoice: async (change: { choice?: VoiceChoice; key?: string }) => {
    const r = await send<{ ok: boolean }>('/api/voice', 'POST', change);
    if (!r.ok) throw new KeychainRefused('/api/voice: the Keychain did not take the key');
  },
  /** A short sample in the voice picked, as audio. Throws `Refused` when the voice fails (502). */
  previewVoice: async (choice: VoiceChoice): Promise<Blob> => {
    const path = '/api/voice/preview';
    const r = await fetch(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ choice })
    });
    if (!r.ok) throw new Refused(path, r.status);
    return r.blob();
  },
  /** "Let Uuli use this AI's tools", from Settings. */
  setAgentTools: (on: boolean) => send<{ ok: boolean }>('/api/agent-tools', 'POST', { on }),
  /** "Uuli answers with", from Settings: an AI this Mac has, or null for None. */
  setAgent: (agent: { cli: DetectedAgent['cli']; profileDir: string } | null) =>
    send<{ ok: boolean }>('/api/agent-tools', 'POST', { agent }),
  /** Whether an AI is picked to answer, for a chat's line under the box. */
  aiPicked: async () => (await get<{ picked: boolean }>('/api/agent-tools')).picked,
  /** "Let my AI study how I write", from Settings: answers whether the study is now on. */
  setWritingStudy: async (on: boolean) =>
    (
      await send<{ status: { study: boolean } }>('/api/writing', 'POST', {
        action: 'study',
        on
      })
    ).status.study,
  /** "Let my AI see my list", from Settings. */
  setAiList: (on: boolean) => send<{ ok: boolean }>('/api/ai-list', 'POST', { on }),
  /** "Let my AI know their names" as saved, for Settings: read alone, so Settings never reads Photos. */
  shareNames: async () => (await get<{ shareNames: boolean }>('/api/people/settings')).shareNames,
  /** "Let my AI know their names", from Settings: the one switch the People page also saves. */
  setShareNames: (on: boolean) => send<{ ok: boolean }>('/api/people', 'POST', { shareNames: on }),
  /** "Uuli reacts to your messages", from Settings. */
  setReactions: (on: boolean) => send<{ ok: boolean }>('/api/reactions', 'POST', { on }),
  /** "Mark promises that are slipping", from Settings. */
  setSlipping: (on: boolean) => send<{ ok: boolean }>('/api/slipping', 'POST', { on }),
  /** "Show what each chat turn saw (debug)", from Settings. */
  setChatDebug: (on: boolean) => send<{ ok: boolean }>('/api/chat-debug', 'POST', { on }),
  /** Removes every kept chat turn trace. */
  clearChatDebug: () => send<{ ok: boolean }>('/api/chat-debug', 'DELETE')
};

/**
 * Saves a rule or switches one on or off, and gives the line Settings shows for what it deleted,
 * or null when nothing went (a rule deletes nothing now, so this is null).
 */
export async function saveRule(g: Partial<Guardrail>): Promise<string | null> {
  const { removed } = await api.saveGuardrail(g);
  if (removed === 1) return 'Uuli deleted 1 thing it had kept that matches this rule.';
  if (removed > 1) return `Uuli deleted ${removed} things it had kept that match this rule.`;
  return null;
}

/**
 * Saves each built-in rule whose switch the setup screen changed, the way Settings saves one, and
 * gives the lines for what each deleted, in order. Empty when nothing changed or nothing went.
 */
export async function saveSwitches(
  guards: Guardrail[],
  on: Record<string, boolean>
): Promise<string[]> {
  const lines: string[] = [];
  for (const g of guards) {
    if (g.enabled === on[g.id]) continue;
    const line = await saveRule({ id: g.id, enabled: on[g.id] });
    if (line) lines.push(line);
  }
  return lines;
}

/** Follow a run's events until it ends. Returns a function that stops listening. */
export function followRun(id: string, on: (e: RunEvent) => void): () => void {
  const es = new EventSource(`/api/run/events?id=${encodeURIComponent(id)}`);
  es.onmessage = (m) => {
    const e = JSON.parse(m.data) as RunEvent;
    on(e);
    if (e.type === 'reveal' || e.type === 'error') es.close();
  };
  es.onerror = () => es.close();
  return () => es.close();
}
