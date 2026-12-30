// Chats on the page: many at once. Switching chats never cancels an answer, and a chat that
// answered while you were elsewhere shows a dot. Within one chat Uuli answers one turn at a time:
// what is sent while it answers waits its turn, unless the user sends it now, and then it joins the
// answer being written. The server keeps the turns; the page shows them.
import { archivedFamilies } from './chat-move.ts';
import { withMarkers, type Attachment } from './attachments.ts';
import { dropChatTyping, unfinished } from '#lib/unfinished.svelte.ts';
import { sayChoice } from '#lib/truth/fix.ts';
import { pickedLine } from '#lib/truth/asking.ts';
import { goto } from '$app/navigation';
import { platform } from '#lib/platform.svelte.ts';
import { api, send as postAction } from '#lib/api.ts';
import type { Notice } from './card-notices.ts';
import { learnedLine } from '#lib/lessons/learned.ts';
import { watch } from '#lib/shell/watch.svelte.ts';
import { toast } from '#lib/ui/toast.svelte.ts';
import { runSave } from '#lib/ui/undo.ts';
import {
  answerReadFolder,
  createChat,
  hasChatActivity,
  refresh,
  sendLine,
  sendWaitingNow,
  showReaction,
  takeBack,
  tryAgainLine,
  undoTakeBack,
  type ChatRow,
  type Line,
  type Progress,
  type Thread
} from './thread.ts';
import type { ChatActivity, ProgressView } from './progress.ts';

export type { ChatRow, Line, Progress };

export const updateReads = $state<Record<string, import('./activity.ts').UpdateRead>>({});
export const workflowReviews = $state<{ parents: string[] }>({ parents: [] });

export const chats = $state<
  Thread & {
    list: ChatRow[];
    openedReply: Record<string, string>;
    progress: Record<string, Progress>;
    active: Record<string, ChatActivity | null>;
    titles: Record<string, string>;
  }
>({
  list: [],
  openedReply: {},
  thinking: {},
  unread: {},
  lines: {},
  liveSets: {},
  open: null,
  progress: {},
  active: {},
  titles: {}
});

// One snapshot for all running chats. The full progress stream stays in the open chat.
export function watchActivity(events: EventSource | null = null) {
  let busy = false;
  let pending = false;
  const abort = new AbortController();
  const check = async () => {
    if (busy) {
      pending = true;
      return;
    }
    busy = true;
    try {
      const r = await fetch('/api/chats?activity', { signal: abort.signal });
      if (!r.ok) return;
      const { active } = (await r.json()) as { active?: typeof chats.active };
      if (!active || abort.signal.aborted) return;
      // A send can finish between snapshots, even before it appeared in the sidebar.
      const ended = Object.keys(chats.thinking).filter((id) => !Object.hasOwn(active, id));
      const added = Object.keys(active).some((id) => !Object.hasOwn(chats.active, id));
      chats.active = active;
      for (const id of Object.keys(active)) chats.thinking[id] = true;
      // Catch up on finished replies when their chat was closed or its stream dropped.
      for (const id of ended) {
        if (chats.thinking[id]) await refresh(chats, id);
      }
      if (added || ended.length) await loadChats();
      if (ended.length) refreshFolders();
    } catch {
      // A missed snapshot does not mean a run stopped.
    } finally {
      busy = false;
      if (pending && !abort.signal.aborted) {
        pending = false;
        void check();
      }
    }
  };
  // A turn submitted elsewhere has no optimistic line in this window. Reading
  // the saved thread also starts followAnswer for an open, previously idle chat.
  function changed() {
    if (chats.open) void refresh(chats, chats.open);
    void loadChats().catch(() => {});
    void check();
  }
  let interrupted = false;
  function reconnect() {
    if (interrupted) changed();
    interrupted = false;
  }
  function lost() {
    interrupted = true;
  }
  const modelChanged = () => window.dispatchEvent(new Event('uuli-chat-models'));
  events?.addEventListener('model', modelChanged);
  events?.addEventListener('chat', changed);
  events?.addEventListener('error', lost);
  events?.addEventListener('open', reconnect);
  void check();
  window.addEventListener('focus', check);
  const timer = setInterval(() => {
    if (Object.keys(chats.thinking).length || Object.keys(chats.active).length) void check();
  }, 3000);
  return () => {
    abort.abort();
    events?.removeEventListener('model', modelChanged);
    events?.removeEventListener('chat', changed);
    events?.removeEventListener('error', lost);
    events?.removeEventListener('open', reconnect);
    clearInterval(timer);
    window.removeEventListener('focus', check);
  };
}

// Returning to Chats must not reopen a placeholder the sidebar just hid.
export function newestChatPath() {
  const hidden = archivedFamilies(chats.list);
  const next = chats.list.find(
    (row) =>
      !hidden.has(row.id) && (hasChatActivity(chats, row) || unfinished('chat:' + row.id).entry)
  );
  return next ? '/chats/' + next.id : '/home';
}

let listRevision = 0;
function refreshFolders() {
  void import('./folders.svelte.ts').then((m) => m.loadFolders()).catch(() => {});
}
export async function loadChats() {
  const revision = ++listRevision;
  const r = await fetch('/api/chats');
  if (!r.ok) return;
  const { chats: rows } = (await r.json()) as { chats: ChatRow[] };
  if (revision === listRevision) chats.list = rows;
}

// The title inside the chat can be private. Always get the sidebar version from
// the list endpoint as soon as the first message reaches the server.
function refreshNewRow(id: string) {
  if (!chats.list.find((c) => c.id === id)?.count) void loadChats().catch(() => {});
}

/**
 * Hears what the answer a chat is making is doing: its real steps and the answer as the AI writes
 * it, from `/api/chats/<id>/progress`. Best effort: when the stream fails, the chat waits for its
 * answer. Returns the way to stop listening.
 */
// The desktop webview also needs connections for global events, message sends and approvals.
const streams = new Map<string, { count: number; persistent: boolean; close: () => void }>();
export function followAnswer(id: string): () => void {
  let stream = streams.get(id);
  if (!stream) {
    const persistent = [...streams.values()].filter((entry) => entry.persistent).length < 2;
    stream = { count: 0, persistent, close: connectAnswer(id, persistent) };
    streams.set(id, stream);
  }
  stream.count++;
  return () => {
    if (--stream.count === 0) {
      stream.close();
      streams.delete(id);
    }
  };
}
function connectAnswer(id: string, persistent: boolean): () => void {
  let source: EventSource | null = null;
  let stopped = false;
  let retry: ReturnType<typeof setTimeout> | undefined;
  const again = async () => {
    source?.close();
    source = null;
    if ((await refresh(chats, id)) && !chats.thinking[id]) {
      void loadChats().catch(() => {});
      refreshFolders();
    }
    // Sent but not yet answering on the server, or the stream dropped: listen again shortly.
    if (!stopped && chats.thinking[id]) retry = setTimeout(connect, 400);
  };
  const apply = (next: ProgressView) => {
    const previous = chats.progress[id];
    chats.progress[id] = { ...next, heard: performance.now() };
    // A queued turn can start without closing the stream. A review can arrive mid-answer.
    if (
      (previous?.stopLine && previous.stopLine !== next.stopLine) ||
      (next.cardRevision && previous?.cardRevision !== next.cardRevision) ||
      (next.fileRevision && previous?.fileRevision !== next.fileRevision)
    )
      void refresh(chats, id);
  };
  const controller = new AbortController();
  let firstSnapshot = true;
  const snapshot = async () => {
    if (stopped) return;
    try {
      const response = await fetch(`/api/chats/${id}/progress?snapshot=1`, {
        signal: controller.signal
      });
      if (!response.ok) return void again();
      const { view, active } = (await response.json()) as {
        view: ProgressView | null;
        active: boolean;
      };
      if (stopped) return;
      if (!active) return void again();
      if (view) {
        if (firstSnapshot) refreshNewRow(id);
        firstSnapshot = false;
        apply(view);
      }
    } catch {
      if (!stopped) return void again();
    }
    if (!stopped) retry = setTimeout(snapshot, 1000);
  };
  const connect = () => {
    if (stopped) return;
    if (!persistent || typeof EventSource === 'undefined') return void snapshot();
    const key = 'answer-cursor:' + id;
    let cursor = '';
    try {
      cursor = sessionStorage.getItem(key) ?? '';
    } catch {}
    const s = new EventSource(
      `/api/chats/${id}/progress` + (cursor ? '?lastEventSeq=' + encodeURIComponent(cursor) : '')
    );
    source = s;
    let first = true;
    s.onmessage = (e: MessageEvent<string>) => {
      if (first) {
        first = false;
        refreshNewRow(id);
      }
      try {
        const next = JSON.parse(e.data) as ProgressView;
        apply(next);
        try {
          if (e.lastEventId) sessionStorage.setItem(key, e.lastEventId);
        } catch {}
      } catch {
        // A message it cannot read: the next one says it all again.
      }
    };
    s.addEventListener('end', () => {
      try {
        sessionStorage.removeItem(key);
      } catch {}
      void again();
    });
    s.onerror = () => {
      if (s.readyState === EventSource.CLOSED) void again();
    };
  };
  connect();
  return () => {
    stopped = true;
    controller.abort();
    clearTimeout(retry);
    source?.close();
  };
}

export async function openChat(id: string) {
  return refresh(chats, id);
}

/**
 * Sends a line and keeps going while the user does something else. While Uuli is answering it
 * waits its turn; with `now` it joins the answer being written, and so does all that waited.
 */
export async function send(
  id: string,
  text: string,
  now = false,
  files: Attachment[] = [],
  review?: import('./pull-status.ts').ReviewPick
) {
  // Uuli's reaction is read on this computer as the line is saved, well before the answer: look
  // for it shortly, and once more in case the model was still waking up.
  for (const ms of [400, 1500]) {
    setTimeout(async () => {
      // Progress only streams in the open chat. Also update the title after leaving for Home.
      if (await refresh(chats, id)) refreshNewRow(id);
    }, ms);
  }
  const accepted = await sendLine(chats, id, text, now, files, review);
  void loadChats();
  return accepted;
}

/**
 * "Send now" on what waits: it joins the answer being written, and one answer comes for all of it.
 * A refused one looks at the chat again. When that look shows lines still waiting, they show
 * waiting and the toast says they send after this answer. When nothing waits, or the look fails,
 * the lines show not queued and the toast says it did not send; Send now adds no failure to them.
 * A line whose own send was refused keeps its failure.
 */
export async function sendNow(id: string) {
  await sendWaitingNow(chats, id, toast);
}

export function canStartChat() {
  // Requests can also start on Tasks, the memory map and the idea cards.
  // Leave the source draft intact if this desktop has no AI to answer it.
  const setup = watch.view?.chatSetup;
  if (setup) {
    toast(
      setup === 'private-mode'
        ? 'Chat is off in Private mode. Review AI providers in Settings.'
        : 'Choose an AI in Settings to start a chat.'
    );
    return false;
  }
  return true;
}

/**
 * A new chat with a first line (and a context, for "tell me about my day"), then open it. A chat
 * the core refuses to make says so in a toast and answers null.
 */
export async function startChat(
  text: string,
  context?: string,
  from?: 'home' | 'make' | { folder?: string; agentSlot?: string; inSlot?: boolean },
  choice?: import('./models.ts').ChatChoice | null,
  projectId?: string
) {
  if (!canStartChat()) return null;
  const home =
    from === 'home'
      ? unfinished('home')
      : typeof from === 'object' && from.agentSlot
        ? unfinished(from.agentSlot)
        : undefined;
  const files = home?.files ?? [];
  if (files.length) text = withMarkers(text, files);
  if (platform.linuxDesktop && (text.trim() || files.length)) {
    const login = await runSave(
      () =>
        postAction<{ ok: boolean; message: string }>('/api/connect', 'POST', {
          action: 'check-chat',
          newChat: true,
          profile: choice?.profile
        }),
      toast
    );
    if (!login?.value.ok) {
      if (login) toast(login.value.message || 'Couldn’t verify the selected AI.');
      return null;
    }
  }
  const moveDraft = files.length > 0;
  const made = await runSave(async () => {
    return await createChat(
      '',
      context,
      choice,
      typeof from === 'object' ? from.folder : undefined
    );
  }, toast);
  if (!made) return null;
  // A failed link must never send a draft without its intended project.
  if (projectId) {
    try {
      await postAction('/api/projects', 'POST', {
        action: 'link',
        chat: made.value.id,
        id: projectId
      });
    } catch {
      toast(
        'Couldn’t open the project. Check the folder and try again. Your message hasn’t been sent.'
      );
      return null;
    }
  }
  // Empty until the first send. The sidebar also checks the live thread while this count is stale.
  const chat = { ...made.value, count: 0 };
  listRevision++;
  chats.list = [chat, ...chats.list.filter((row) => row.id !== chat.id)];
  chats.lines[chat.id] = [];
  if (typeof from !== 'object' || !from.inSlot) await goto(`/chats/${chat.id}`);
  if (text.trim()) {
    const draft = typeof from === 'string' ? unfinished(from) : home;
    const done =
      draft && withMarkers(draft.text, draft.files) === text.trim() ? draft.submit() : undefined;
    // Move attachments into the opened chat so a refusal restores them where the user is.
    if (moveDraft) {
      const target = unfinished('chat:' + chat.id);
      target.attach(text, files);
      done?.(true);
      const finish = target.submit();
      void send(chat.id, text, false, files).then((ok) => finish?.(ok));
    } else void send(chat.id, text).then((ok) => done?.(ok));
  }
  return chat.id;
}

/** Throws when the core refuses, so the chat stays in the list and the page can say so. */
export async function removeChat(id: string) {
  await api.deleteChat(id);
  dropChatTyping(id);
  chats.list = chats.list.filter((c) => c.id !== id);
  delete updateReads[id];
  delete chats.lines[id];
  delete chats.liveSets?.[id];
  delete chats.progress[id];
  delete chats.active[id];
  delete chats.thinking[id];
  delete chats.unread[id];
  delete chats.openedReply[id];
}

/**
 * Takes Uuli's reaction off one of your lines. Uuli learns not to react to a message like it, and
 * says so with Undo, which puts the reaction back and only then forgets the lesson. A refused
 * take-back puts the reaction back and says it did not save. A refused Undo says it did not undo;
 * if the core refuses both the lesson's step and taking the reaction off again, the reaction stays
 * on and the lesson is kept.
 */
export async function takeBackReaction(id: string, line: Line) {
  const emoji = line.reaction;
  if (!emoji) return;
  showReaction(chats, id, line.id, null);
  const taken = await runSave(() => takeBack(id, line.id), toast);
  if (!taken) {
    showReaction(chats, id, line.id, emoji);
    return;
  }
  const lesson = taken.value.learned;
  toast(lesson ? learnedLine(lesson) : 'Reaction removed.', () =>
    undoTakeBack(chats, id, line.id, emoji, lesson?.id)
  );
}

/**
 * "Did you mean X or Y?" under a note: the pick binds the note to that line by id (`ref` null is
 * "Neither"), and the question gives way to a line that says what the pick did (`pickedLine`),
 * which stays. The note's own Undo takes the pick back too.
 */
export async function answerAsking(id: string, line: Line, claim: string, ref: string | null) {
  const was = line.noted ?? null;
  const set = (noted: Line['noted']) =>
    (chats.lines[id] = (chats.lines[id] ?? []).map((l) =>
      l.id === line.id ? { ...l, noted } : l
    ));
  const option = (was ?? [])
    .find((n) => n.asking?.claim === claim)
    ?.asking?.options.find((o) => o.ref === ref);
  const picked = pickedLine(option ?? null);
  set(
    (was ?? []).map((n) => (n.asking?.claim === claim ? { ...n, asking: undefined, picked } : n))
  );
  const done = await sayChoice(line.id, claim, ref);
  if (!done) {
    set(was);
    toast('That did not save. Try again.');
  }
}

/**
 * Try again on an answer that went wrong. While it answers, the page follows it as any answer;
 * a refusal says so in a toast.
 */
export async function tryAgain(id: string, answer: string) {
  if (!(await tryAgainLine(chats, id, answer))) toast('That did not go through. Try again.');
}

/**
 * "Let Uuli read <folder>?" under an answer: Yes adds the folder and optionally continues the task.
 * False when it did not go through; the card stays as it was.
 */
export async function readFolder(
  id: string,
  answer: string,
  path: string,
  yes: boolean,
  proceed = true
) {
  try {
    const r = await answerReadFolder(chats, id, answer, path, yes, proceed);
    if (typeof window !== 'undefined')
      window.dispatchEvent(new CustomEvent('uuli-review-updated', { detail: id }));
    if (!r.ok) toast(r.message ?? 'That did not save. Try again.');
    return r.ok;
  } catch {
    toast('That did not save. Try again.');
    return false;
  }
}

/** The chat's lines read again, after an Undo the core decides how to show. */
export async function readAgain(id: string) {
  const ok = await refresh(chats, id);
  if (typeof window !== 'undefined')
    window.dispatchEvent(new CustomEvent('uuli-review-updated', { detail: id }));
  return ok;
}

/**
 * Undo on what Uuli noted from your line: it forgets it, and a care it marked done is as it was.
 * The line stops showing it at once; it comes back when the server could not forget it.
 */
export async function forgetNote(id: string, line: Line, note: string) {
  const was = line.noted ?? null;
  const set = (noted: Line['noted']) =>
    (chats.lines[id] = (chats.lines[id] ?? []).map((l) =>
      l.id === line.id ? { ...l, noted } : l
    ));
  set((was ?? []).filter((n) => n.id !== note));
  const r = await fetch(`/api/chats/${id}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ unnote: { line: line.id, id: note } })
  }).catch(() => null);
  const ok = r?.ok && ((await r.json()) as { ok: boolean }).ok;
  if (ok) toast('Forgotten.');
  else {
    set(was);
    toast('That did not save. Try again.');
  }
}

/** Called only after the control confirms its change. Never retry the underlying action here. */
export async function noteCard(chat: string, line: string, kind: Notice, index = 0) {
  try {
    await postAction('/api/chats/' + encodeURIComponent(chat), 'POST', {
      notice: { line, kind, index, key: crypto.randomUUID() }
    });
    if (!(await readAgain(chat))) toast('Reopen this chat to see your choice.');
  } catch {
    toast('Your choice took effect, but Uuli couldn’t record it in chat.');
  }
}

let seenSummaries: Set<string> | undefined;
export function showSummaries(rows: { id: string; parent: string }[]) {
  const seen = seenSummaries;
  seenSummaries = new Set(rows.map((r) => r.id));
  if (!seen) return;
  const fresh = rows.filter(
    (r) =>
      !seen.has(r.id) && !chats.lines[r.parent]?.some((l) => l.id === r.id && l.trail?.runs?.length)
  );
  if (!fresh.length) return;
  for (const parent of new Set(fresh.map((r) => r.parent))) {
    // The HUD needs the latest line to distinguish a finished answer from a pending request.
    if (chats.open !== parent) chats.unread[parent] = true;
    void refresh(chats, parent);
  }
  if (fresh.some((r) => r.parent !== chats.open)) toast('Your team posted a run summary.');
  void loadChats().catch(() => {});
}
