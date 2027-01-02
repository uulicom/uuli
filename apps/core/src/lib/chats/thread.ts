import { hasStoredActivity } from './activity.ts';
import {
  attachmentForm,
  attachmentReasons,
  checkMarkedFiles,
  attachmentWarning,
  AttachmentError,
  type Attachment
} from './attachments.ts';
// A chat's lines and the requests that change them, plain TypeScript so a test can drive them;
// `store.svelte.ts` holds the page's state. Uuli answers one turn at a time per chat; the server
// keeps the turns and the page reads its lines back after each send.
import type { Withheld } from '@uuli/contract';
import { Refused, send } from '#lib/api.ts';
import { itemSaves, type ItemSave } from '#lib/keepers/nudge.ts';
import type { Learned as LessonLearned } from '#lib/lessons/learned.ts';
import { unlearn } from '#lib/lessons/requests.ts';
import { heldName } from '#lib/held.ts';
// A type only: erased at build, so the page loads nothing from the server.
import type { MarkDone } from '#lib/server/corrections.ts';
import { plural } from '#lib/settings/words.ts';
import { NOT_SENT, runSend, SEND_NOW_WAITS } from '#lib/ui/undo.ts';
import type { ChatUpdate, FollowUp, ProgressView, Trail } from './progress.ts';

export interface ChatRow {
  id: string;
  title: string;
  sidebarTitle?: string;
  providerMark?: import('./provider-marks.ts').ProviderMarkId;
  context: string | null;
  agentId?: string | null;
  guestIds?: string[];
  updated_at: string;
  last?: string | null;
  unreadReply?: string | null;
  count?: number;
  /** When it was archived (`folders.svelte.ts`); null or missing for a chat in the list. */
  archived_at?: string | null;
  /** The folder it is in, if any. */
  folder_id?: string | null;
  /** Shown as "Private chat, <day>" in lists: a rule covers it or the user marked it. */
  private?: boolean;
  /** The user's own choice from the menu: true private, false show its title, null by the rules. */
  title_private?: boolean | null;
  title_renamed?: boolean;
  retained?: boolean;
}

// Only the bubble can read this window's copy. JSON, history and actions use the saved text.

export function bubbleText(line: Line) {
  if (line.role === 'you' && line.trail?.reviewed && !line.blocked)
    return 'This message wasn’t saved because it may contain a secret.';
  return line.text;
}

export interface Line {
  inbox_unread?: boolean;
  created_at?: string;
  id: string;
  role: 'you' | 'uuli';
  text: string;
  attachedImages?: import('./progress.ts').GeneratedImage[];
  sources?: string[] | null;
  /**
   * What an answer rested on, for "That's wrong". Empty when it names none; null where there is no answer to
   * correct (no answer came back, the user's lines, older answers). `lineActions` reads it.
   */
  cites?: string[] | null;
  /** What the rules held back from an answer, by category and count. Null on the user's lines. */
  held?: Withheld[] | null;
  /** The Never say rules an answer made when asked to keep something private, for their Undo. */
  rules?: { id: string; phrase: string }[] | null;
  /** Sent while Uuli was answering: it waits for the next turn. */
  queued?: boolean;
  joinable?: boolean;
  /** The emoji Uuli put on one of your lines, picked on this computer. */
  reaction?: string | null;
  /** What Uuli kept from one of your lines: each shows as "Noted" with Undo. */
  noted?:
    | {
        id: string;
        text: string;
        /** A list tool made it: it shows as a change to Your list, not as "Noted". */
        tool?: string;
        /** Where the tool's card says the change is, when not Your list ("Your buckets"). */
        where?: string;
        /** The user's own words the list change rests on: "because you said: …" on its card. */
        because?: string;
        /** The button's word on a card that waits for a yes ("Move", "Join", "Do it"). */
        act?: string;
        /** A calendar change (`CalendarCard.svelte`): Undo, or Yes and Not now while it waits. */
        calendar?: string;
        eventTitle?: string;
        eventWhen?: string;
        waiting?: boolean;
        items?: { id: string; title?: string }[];
        /** "Did you mean X or Y?": the note named no line Uuli could bind, so it asks. */
        asking?: { claim: string; options: { ref: string; label: string }[] };
        /** What the pick (or "Neither") did, said under the note once it was answered. */
        picked?: string;
        /**
         * "Still right?": the told lines and beliefs the note bears on that the turn left open,
         * every one, each while it still asks.
         */
        stillRight?: { claim: string; text: string }[];
        /** A line the user asked Uuli to forget: it shows "Forgot", and Undo brings it back. */
        forgot?: boolean;
        /** A later word of theirs replaced what this note kept: it shows as replaced. */
        replaced?: boolean;
      }[]
    | null;
  /** The steps an answer took, folded under it. */
  trail?: Trail | null;
  sets?: import('./work.svelte.ts').WorkSet[];
  /** Keeps a line's place on the page when the server's copy replaces the page's own. */
  key?: string;
  /**
   * On the user's line, the words shown when the core refused it (page copy only). On Uuli's line,
   * true for a turn Uuli could not answer. `lineActions` reads it.
   */
  failed?: string | boolean;
  blocked?: boolean;
}

/** The part of the page's chat state a send changes. */
export interface Thread {
  onMissing?: (id: string) => void;
  /** Chats waiting on an answer. */
  thinking: Record<string, boolean>;
  /** Chats that answered while not on screen. */
  unread: Record<string, boolean>;
  /** Lines per chat, once opened or sent to. */
  lines: Record<string, Line[]>;
  /** Review cards move to the saved answer in the same history read that returns it. */
  liveSets?: Record<string, NonNullable<Line['sets']>>;
  /** The chat on screen. */
  open: string | null;
  /** What the answer each chat is making is doing, while a page watches it. */
  progress?: Record<string, Progress>;
  /** Each opened chat's real title, shown only inside it: a private chat's list title is neutral. */
  titles?: Record<string, string>;
}

// The list count can stay zero from chat creation through the first answer.
export function hasChatActivity(
  state: Thread,
  row: Pick<ChatRow, 'id' | 'count' | 'title_renamed' | 'retained'>
) {
  return (
    hasStoredActivity(row) ||
    !!state.thinking[row.id] ||
    !!state.lines[row.id]?.some((line) => !line.blocked)
  );
}

/** The answer being made, as last heard, and when it was heard (`performance.now()`). */
export type Progress = ProgressView & { heard: number };

/** A displayed post keeps a reference to the saved message that owns it. */
export type ThreadLine = Line & {
  post?: {
    line: string;
    update: string;
    answer?: string;
    provider: ChatUpdate['provider'];
    acpName?: string;
    at: number;
    seq?: number;
  };
};

export function sentTime(line: Line) {
  return line.trail?.sentAt ?? Date.parse(line.created_at ?? '');
}

export const FOLLOW_UP = {
  sent: 'You sent a follow-up to the running task.',
  unknown: 'Uuli couldn’t confirm delivery of your follow-up. Check before sending it again.'
};

export function followUpReceipts(lines: Line[], live: FollowUp[] = []) {
  const delivery = new Map(live.filter((f) => f.at === undefined).map((f) => [f.line, f.delivery]));
  const decisions = new Map<string, string[]>();
  let start = 0;
  for (const [i, line] of lines.entries()) {
    if (line.role !== 'uuli') continue;
    const trail = line.trail;
    for (const f of trail?.followUps ?? [])
      if (f.at === undefined) delivery.set(f.line, f.delivery);
    // Old answers saved only text. Leave ambiguous receipts in their original place.
    if (!trail?.followUps && trail?.decisions?.length) {
      const isReceipt = (text: string) => text === FOLLOW_UP.sent || text === FOLLOW_UP.unknown;
      const legacy = trail.decisions.filter((d) => typeof d === 'string');
      const old = legacy.filter(isReceipt);
      if (old.length) {
        const sent = lines
          .slice(start, i)
          .filter((l) => l.trail?.sentAt !== undefined && !l.trail.reviewed && !l.trail.hasFiles);
        if (sent.length === old.length) {
          old.forEach((text, j) =>
            delivery.set(sent[j].id, text === FOLLOW_UP.sent ? 'sent' : 'unknown')
          );
          decisions.set(
            line.id,
            legacy.filter((text) => !isReceipt(text))
          );
        }
      }
    }
    start = i + 1;
  }
  return { delivery, decisions };
}

// Display posts between the messages they belong to. Keep them out of the prompt history,
// queued messages, retry and correction logic, which all work on the original lines.
export function threadLines(lines: Line[], live?: ChatUpdate[], started?: number): ThreadLine[] {
  // Posts live on prompts, but edited copies belong to the answer for that turn.
  const answers = new Map<string, string>();
  for (const line of lines) {
    if (line.role !== 'uuli' || line.failed) continue;
    for (const id of line.trail?.postIds ?? []) answers.set(id, line.id);
  }
  const out: ThreadLine[] = [];
  const seen = new Set<string>();
  let turnStart = 0;
  function add(post: ChatUpdate, owner: string, index: number, start?: number, answer?: string) {
    const update = post.id ?? 'legacy-' + index;
    const id = 'post-' + (post.id ?? owner + ':' + index);
    if (seen.has(id)) return;
    seen.add(id);
    const sentAt = post.sentAt ?? (start === undefined ? undefined : start + post.at);
    const row: ThreadLine = {
      id,
      role: 'uuli',
      text: post.text,
      post: {
        line: owner,
        answer: answer ?? answers.get(update),
        update,
        provider: post.provider,
        ...(post.acpName ? { acpName: post.acpName } : {}),
        at: post.at,
        seq: post.seq
      },
      trail: {
        steps: [],
        ms: 0,
        summary: '',
        sentAt,
        savedNote: post.savedNote,
        savedTask: post.savedTask
      }
    };
    // Older replies only have elapsed times. Keep estimates within their own turn.
    let at = out.length;
    if (!post.after && sentAt !== undefined)
      while (at > turnStart + 1 && sentTime(out[at - 1]) > sentAt) at--;
    out.splice(at, 0, row);
  }
  for (const line of lines) {
    const trail = line.trail;
    trail?.updates?.forEach((post, i) =>
      add(post, line.id, i, sentTime(line) - trail.ms, line.failed ? undefined : line.id)
    );
    out.push(line);
    if (line.role === 'uuli') turnStart = out.length;
    trail?.posts?.forEach((post, i) => add(post, line.id, i));
    live?.forEach((post, i) => {
      if (post.after === line.id) add(post, line.id, i, started);
    });
  }
  live?.forEach((post, i) => add(post, post.after ?? '', i, started));
  return out;
}

/** What a chat line offers under it, in the order the row shows them. */
export type LineAction = 'copy' | 'run' | 'savedNote' | 'savedTask' | 'wrong';

export function lineActions(
  l: Pick<Line, 'role' | 'cites' | 'failed' | 'text' | 'trail'>
): LineAction[] {
  if (l.role === 'you' && l.trail?.reviewed) return [];
  if (l.role === 'you') return l.text.trim() ? ['copy', 'run', 'savedNote', 'savedTask'] : [];
  if (l.failed) return [];
  const actions: LineAction[] = l.text.trim() ? ['copy', 'savedNote', 'savedTask'] : [];
  if (Array.isArray(l.cites)) actions.push('wrong');
  return actions;
}

/** A direct mention can have several consecutive answers, including failures. */
export function answeringGuests(lines: Line[], question: string) {
  const guests: NonNullable<Trail['guest']>[] = [];
  const start = lines.findIndex((l) => l.id === question && l.role === 'you');
  if (start >= 0)
    for (const line of lines.slice(start + 1)) {
      const guest = line.trail?.guest;
      if (!guest?.direct || line.role !== 'uuli') break;
      guests.push(guest);
    }
  return guests;
}

/** Run again starts a new request. A saved snapshot is never silently attached as a new upload. */
export function repeatPrompt(line: Line, answer?: Line) {
  const files =
    line.trail?.hasFiles ||
    (answer?.trail?.attachments && /\[#(?:Image|File) \d+\]/.test(line.text));
  return files
    ? { attach: true, text: line.text.replace(/\[#(?:Image|File) \d+\] ?/g, '').trim() }
    : { attach: false, text: line.text };
}

/** What the rules held back from an answer, by category and count only; null when nothing. */
export function heldLine(held: Line['held']): string | null {
  const said = (held ?? [])
    .filter((h) => h.count > 0)
    .map((h, i) => {
      const under = `under ${heldName(h.category)}`;
      return i ? `${h.count} ${under}` : `${plural(h.count, 'item', 'items')} held ${under}`;
    });
  if (said.length < 2) return said[0] ?? null;
  return `${said.slice(0, -1).join(', ')} and ${said.at(-1)}`;
}

/**
 * The held line as said under an answer. Only secrets and messages written to steer an AI are
 * held now, and neither has a switch: secrets say why they never go, so a count is never a mystery.
 */
export function heldLink(held: Line['held']): string | null {
  const line = heldLine(held);
  if (!line) return null;
  return (held ?? []).some((h) => h.count > 0 && h.category === 'credentials')
    ? `${line}. Uuli left out context that may contain passwords, keys or access codes.`
    : `${line}.`;
}

/** The one-tap Mark done under a corrected answer: its words, and the list's own Done save. */
export interface DoneButton {
  label: string;
  save: ItemSave;
}

/**
 * The Mark done "That's wrong" brings when the truth route offers an item the user's words say
 * is done. It closes through the list's own Done, with its Undo. A held item has no title.
 */
export function doneButton(res: { offer?: MarkDone | null }): DoneButton | null {
  if (!res.offer) return null;
  const label = res.offer.title === null ? 'Mark it done' : `Mark done: ${res.offer.title}`;
  return { label, save: itemSaves.done(res.offer.id) };
}

const chatPath = (id: string) => `/api/chats/${encodeURIComponent(id)}`;
const keyOf = (l: Line) => l.key ?? l.id;

/** A new chat. Throws when the core refuses, so nothing opens. */
export function createChat(
  title: string,
  context?: string,
  choice?: import('./models.ts').ChatChoice | null,
  folder?: string,
  forkLine?: string,
  offer?: import('./progress.ts').ChatOfferRef,
  reviewed?: import('./models.ts').ModeScope
): Promise<ChatRow> {
  return send<{ chat: ChatRow }>('/api/chats', 'POST', {
    title,
    forkLine,
    offer,
    reviewed,
    context,
    ...(choice ? { choice } : {}),
    ...(folder !== undefined ? { folder } : {})
  }).then((j) => j.chat);
}

/** Lines the page sent that the server may not have yet, by chat. */
const sending = new Map<string, Set<string>>();
// A slow history read from before a send or stream end must not undo a newer refresh.
const reading = new Map<string, symbol>();

// Keep the draft callback for a file send until its answer is saved. The shared history
// refresh settles these without a held connection or a separate poll per message.
const fileReplies = new Map<
  string,
  Map<string, { done: (ok: boolean) => void; files: Attachment[] }>
>();
function settleFiles(id: string, lines: Line[]) {
  const pending = fileReplies.get(id);
  if (!pending) return;
  for (const [line, { done }] of pending) {
    const i = lines.findIndex((l) => l.id === line);
    const reply = i < 0 ? undefined : lines.slice(i + 1).find((l) => l.role === 'uuli');
    done(!!reply && !reply.failed);
  }
  fileReplies.delete(id);
}

/**
 * The server's lines in place of the page's, each keeping its key so nothing plays in again. A
 * line on its way stays at the end; a refused line the server lacks keeps its place.
 */
function merge(
  id: string,
  prev: Line[],
  next: Line[],
  queued: Set<string>,
  joinable: Set<string>
): Line[] {
  const locals = prev.filter((l) => l.id.startsWith('local-'));
  const out = next.map((m): Line => {
    const line: Line = {
      ...m,
      queued: queued.has(m.id),
      ...(joinable.has(m.id) && { joinable: true })
    };
    const had = prev.find((p) => p.id === m.id);
    if (had) {
      return { ...line, key: keyOf(had), ...(had.failed ? { failed: had.failed } : {}) };
    }
    // Reviewed lines share a placeholder. Only the POST receipt identifies their owner.
    if (m.role !== 'you' || m.trail?.reviewed) return line;
    // A line on its way before one already refused, so a line sent again takes the new copy.
    const i = [
      locals.findIndex((l) => l.text === m.text && !l.failed),
      locals.findIndex((l) => l.text === m.text)
    ].find((at) => at >= 0);
    if (i === undefined) return line;
    const [l] = locals.splice(i, 1);
    sending.get(id)?.delete(l.id);
    return { ...line, key: keyOf(l), ...(l.failed ? { failed: l.failed } : {}) };
  });
  for (const l of locals.filter((x) => x.failed)) {
    const before = prev
      .slice(0, prev.indexOf(l))
      .findLast((p) => out.some((o) => keyOf(o) === keyOf(p)));
    out.splice(before ? out.findIndex((o) => keyOf(o) === keyOf(before)) + 1 : 0, 0, l);
  }
  return [...out, ...locals.filter((l) => !l.failed && sending.get(id)?.has(l.id))];
}

/**
 * Takes the chat as the server has it: its lines, which wait their turn, and whether Uuli is
 * answering. False when the core did not answer, and the page keeps what it shows. Never throws.
 */
export async function refresh(state: Thread, id: string): Promise<boolean> {
  const read = Symbol();
  reading.set(id, read);
  try {
    const r = await fetch(chatPath(id));
    if (reading.get(id) !== read) return true;
    if (r.status === 404) {
      settleFiles(id, []);
      state.onMissing?.(id);
      delete state.liveSets?.[id];
      delete state.thinking[id];
      delete state.progress?.[id];
    }
    if (!r.ok) return false;
    const j = (await r.json()) as {
      chat?: { title?: string };
      messages: Line[];
      liveSets?: Line['sets'];
      thinking?: boolean;
      queued?: string[];
      joinable?: string[];
    };
    if (reading.get(id) !== read) return true;
    state.lines[id] = merge(
      id,
      state.lines[id] ?? [],
      j.messages,
      new Set(j.queued ?? []),
      new Set(j.joinable ?? [])
    );
    if (state.liveSets) {
      if (j.thinking && j.liveSets?.length) state.liveSets[id] = j.liveSets;
      // Linking removes the live proposal just before its answer is inserted.
      // Keep the same approval card until the answer takes ownership.
      else if (
        !j.thinking ||
        j.messages.some((m) =>
          m.sets?.some((s) => state.liveSets?.[id]?.some((prior) => prior.id === s.id))
        )
      )
        delete state.liveSets[id];
    }
    if (state.titles && j.chat?.title) state.titles[id] = j.chat.title;
    if (!j.thinking) settleFiles(id, j.messages);
    if (j.thinking || sending.get(id)?.size) state.thinking[id] = true;
    else {
      // Even a reaction refresh can be the first read to see a background answer.
      if (state.thinking[id] && state.open !== id && j.messages.at(-1)?.role === 'uuli')
        state.unread[id] = true;
      delete state.thinking[id];
      delete state.progress?.[id];
    }
    return true;
  } catch {
    return false;
  } finally {
    if (reading.get(id) === read) reading.delete(id);
  }
}

/**
 * Puts the user's line in chat `id` and asks for the answer. While Uuli answers it waits its
 * turn; with `now` it and all that waited join the answer being written. A refused line stays
 * with its failure under it and is never resent on its own. Never throws, so `thinking` clears.
 */
export function pendingQuestion(state: Thread, id: string, text: string) {
  const line: Line = {
    id: 'local-' + crypto.randomUUID(),
    role: 'you',
    text,
    created_at: new Date().toISOString(),
    queued: false
  };
  state.lines[id] = [...(state.lines[id] ?? []), line];
  if (!sending.has(id)) sending.set(id, new Set());
  sending.get(id)!.add(line.id);
  return () => {
    sending.get(id)?.delete(line.id);
    if (state.lines[id]?.some((l) => l.id === line.id))
      state.lines[id] = state.lines[id].filter((l) => l.id !== line.id);
  };
}

export async function sendLine(
  state: Thread,
  id: string,
  text: string,
  now = false,
  files: Attachment[] = [],
  review?: import('./pull-status.ts').ReviewPick
) {
  const busy = !!state.thinking[id];
  const line: Line = {
    created_at: new Date().toISOString(),
    id: `local-${crypto.randomUUID()}`,
    role: 'you',
    text,
    ...(files.length
      ? {
          trail: {
            steps: [],
            summary: '',
            ms: 0,
            hasFiles: true
          }
        }
      : {}),
    queued: busy && !now
  };
  const lines = (state.lines[id] ?? []).filter((l) => !l.blocked);
  state.lines[id] = [...(now ? lines.map((l) => ({ ...l, queued: false })) : lines), line];
  if (!sending.has(id)) sending.set(id, new Set());
  sending.get(id)!.add(line.id);
  state.thinking[id] = true;
  let warning: string | undefined;
  const said = await runSend(
    async () => {
      try {
        const body = files.length
          ? await attachmentForm(text, now, files)
          : { text, now, ...(review ? { review } : {}) };
        return await send<{ reply?: Line; accepted?: string }>(chatPath(id), 'POST', body, {
          Prefer: 'respond-async'
        });
      } catch (e) {
        if (e instanceof AttachmentError) warning = e.message;
        else if (files.length && e instanceof Refused) {
          const problems = new Map(
            e.issues?.map(({ marker, reason }) => [marker, attachmentReasons[reason]])
          );
          for (const item of files) item.problem = problems.get(item.marker);
          warning = checkMarkedFiles(files) ?? attachmentWarning(e.status);
        }
        throw e;
      }
    },
    (failed) => {
      // By key: a look meanwhile may have put the server's copy in its place.
      state.lines[id] = (state.lines[id] ?? []).map((l) =>
        keyOf(l) === line.id
          ? {
              ...l,
              queued: false,
              failed: warning ?? failed,
              ...(warning ? { blocked: true, text: '' } : {})
            }
          : l
      );
    }
  );
  sending.get(id)?.delete(line.id);
  const accepted = said?.value.accepted;
  if (accepted) {
    state.thinking[id] = true;
    const saved = state.lines[id]?.find((l) => l.id === line.id);
    if (saved) {
      saved.key = line.id;
      saved.id = accepted;
    }
    const filesDone = files.length ? Promise.withResolvers<boolean>() : undefined;
    if (filesDone) {
      if (!fileReplies.has(id)) fileReplies.set(id, new Map());
      fileReplies.get(id)!.set(accepted, { done: filesDone.resolve, files });
    }
    // Acceptance is not completion. The stream and activity watcher pick up the final
    // answer even when the user switches chats or this first look fails.
    await refresh(state, id);
    return filesDone?.promise ?? true;
  }
  if (!(await refresh(state, id))) {
    // The look after the answer failed: show the answer once (every line of a turn brings the
    // same one); a later look replaces it by id.
    const reply = said?.value.reply;
    const shown = state.lines[id] ?? [];
    if (reply && !shown.some((l) => l.id === reply.id)) state.lines[id] = [...shown, reply];
    if (!sending.get(id)?.size) {
      delete state.thinking[id];
      delete state.progress?.[id];
    }
  }
  // An answer or a failure line landed in a chat not on screen: its dot says to look.
  if (state.open !== id) state.unread[id] = true;
  // The temporary files are gone after this response. Restore a failed turn in the editor.
  if (files.length && said?.value.reply?.failed) return false;
  return !!said || state.lines[id]?.some((l) => l.key === line.id && l.id !== line.id) === true;
}

/**
 * Try again on chat `id`'s last answer, `answer`, which went wrong: the core answers its lines
 * again and keeps nothing twice. The chat shows Uuli thinking until the answer is in. False when
 * the core refused (it is answering, or that answer is not the last one that went wrong). Never
 * throws, so `thinking` clears.
 */
export async function tryAgainLine(state: Thread, id: string, answer: string): Promise<boolean> {
  state.thinking[id] = true;
  state.lines[id] = (state.lines[id] ?? []).filter((l) => l.id !== answer);
  // Thinking until the answer is in, whatever a look meanwhile says.
  if (!sending.has(id)) sending.set(id, new Set());
  sending.get(id)!.add(answer);
  let ok = true;
  try {
    await send(chatPath(id), 'POST', { again: answer }, { Prefer: 'respond-async' });
  } catch {
    ok = false;
  }
  sending.get(id)?.delete(answer);
  // Acceptance releases the connection while the answer runs. Only the
  // activity watcher or a completed history read should mark a reply unread.
  if (!(await refresh(state, id)) && !ok && !sending.get(id)?.size) {
    delete state.thinking[id];
    delete state.progress?.[id];
  }
  return ok;
}

/**
 * The user's answer to "Let Uuli read <folder>?" under `answer`. On Yes the core adds the folder
 * and, when the answer is the chat's last line, asks it again: the page shows it thinking until
 * the new answer is in. Throws when the core refuses; `message` when Uuli cannot add the folder.
 */
export async function answerReadFolder(
  state: Thread,
  id: string,
  answer: string,
  path: string,
  yes: boolean,
  proceed = true
): Promise<{ ok: boolean; again?: boolean; message?: string }> {
  const asking = yes && proceed && state.lines[id]?.at(-1)?.id === answer;
  if (asking) {
    state.thinking[id] = true;
    if (!sending.has(id)) sending.set(id, new Set());
    sending.get(id)!.add(answer);
  }
  try {
    return await send<{ ok: boolean; again?: boolean; message?: string }>(chatPath(id), 'POST', {
      readFolder: { answer, path, yes, continue: yes && proceed }
    });
  } finally {
    if (asking) sending.get(id)?.delete(answer);
    if (!(await refresh(state, id)) && !sending.get(id)?.size) {
      delete state.thinking[id];
      delete state.progress?.[id];
    }
  }
}

export async function undoQueued(
  state: Thread,
  id: string,
  line: Line,
  draft: Pick<
    ReturnType<typeof import('./project-discovery.ts').sessionComposer>,
    'text' | 'files' | 'attach'
  >
) {
  const pending = fileReplies.get(id)?.get(line.id);
  const { ok } = await send<{ ok: boolean }>(chatPath(id), 'POST', { undoQueued: line.id });
  if (ok) {
    pending?.done(true);
    fileReplies.get(id)?.delete(line.id);
    state.lines[id] = (state.lines[id] ?? []).filter((item) => item.id !== line.id);
  }
  void refresh(state, id);
  if (!ok) return null;
  if (pending && !draft.text && !draft.files.length) {
    draft.attach(line.text, pending.files);
    return { reattach: false };
  }
  const prompt = repeatPrompt(line);
  draft.text = [draft.text, prompt.text].filter(Boolean).join('\n\n');
  return { reattach: prompt.attach };
}

/**
 * "Send now": what waits joins the answer being written. Throws when the core refuses; false when
 * nothing waited or the answer was already in.
 */
export async function joinNow(id: string): Promise<boolean> {
  return (await send<{ ok: boolean }>(chatPath(id), 'POST', { sendNow: true })).ok;
}

/**
 * Send now on chat `id`'s waiting lines, then a look. On a refusal `fail` says the lines still
 * wait (`SEND_NOW_WAITS`) when the look shows them waiting, else that it did not send. Never throws.
 */
export async function sendWaitingNow(state: Thread, id: string, fail: (line: string) => void) {
  state.lines[id] = (state.lines[id] ?? []).map((l) => ({ ...l, queued: false }));
  let refused = false;
  try {
    await joinNow(id);
  } catch {
    // Not `runSend`: which words to show depends on the look below.
    refused = true;
  }
  const looked = await refresh(state, id);
  if (!refused) return;
  const waits = looked && (state.lines[id] ?? []).some((l) => l.queued);
  fail(waits ? SEND_NOW_WAITS : NOT_SENT);
}

/**
 * Takes Uuli's reaction off line `line` and answers the lesson it taught, if any. Throws when the
 * core refuses or the line had no reaction to take, so the page puts it back and says so.
 */
export async function takeBack(id: string, line: string): Promise<{ learned?: LessonLearned }> {
  const path = chatPath(id);
  const j = await send<{ ok: boolean; learned?: LessonLearned }>(path, 'POST', { takeBack: line });
  if (!j.ok) throw new Refused(path, 200);
  return j.learned ? { learned: j.learned } : {};
}

/** The reaction goes back on its line. Throws when the core refuses. */
export async function putBack(id: string, line: string, emoji: string): Promise<void> {
  const path = chatPath(id);
  const j = await send<{ ok: boolean }>(path, 'POST', { restore: { line, emoji } });
  if (!j.ok) throw new Refused(path, 200);
}

/** Shows `reaction` (none when null) on line `line` of chat `id` on the page. */
export function showReaction(state: Thread, id: string, line: string, reaction: string | null) {
  state.lines[id] = (state.lines[id] ?? []).map((l) => (l.id === line ? { ...l, reaction } : l));
}

/**
 * Undo of a reaction taken back: the reaction goes back on its line first, and the lesson the
 * take-back taught (`lesson`, its id) goes only once that took. When the core refuses the lesson's
 * step, the reaction comes off again. If the core refuses that too, the reaction stays on and the
 * lesson is kept. Throws on any refusal, so the toast says "That did not undo.".
 */
export async function undoTakeBack(
  state: Thread,
  id: string,
  line: string,
  emoji: string,
  lesson?: string
): Promise<void> {
  await putBack(id, line, emoji);
  if (lesson && !(await unlearn(lesson))) {
    // Taking it off again teaches the same lesson, which is kept: nothing new to say. If the core
    // refuses that too, the reaction is back on its line, and the page shows it so.
    await takeBack(id, line).catch(() => showReaction(state, id, line, emoji));
    throw new Error('/api/lessons: refused');
  }
  showReaction(state, id, line, emoji);
}
