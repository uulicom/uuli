import { awakeActions, phoneAwake } from './awake.ts';
import { verifyProposal, repoActions, repoAction, repoSummary } from './workbench-repo.ts';
import { terminalActions, phoneTerminal, disconnectTerminal } from './workbench-terminal.ts';
import { artifactActions, artifacts } from '../artifacts.ts';
import { createHash, randomUUID } from 'node:crypto';
import { memory } from '@uuli/memory';
import { z } from 'zod';
import { changes, fingerprints } from '@uuli/remote-protocol';
import type { Action, Media, Message, Peer, Permit, Progress, Result } from '@uuli/remote-protocol';
import type { PermitAsk } from '../../permits/types.ts';
import { hasStoredActivity } from '../../chats/activity.ts';
import { archivedFamilies } from '../../chats/chat-move.ts';
import { MAX_BYTES } from '../../chats/attachments.ts';
import { answerPermit, permitAsks, watchPermits } from '../ai/permits.ts';
import { withAttachments, type ChatAttachment } from '../chat-attachments.ts';
import { withChatTarget } from '../chat-context.ts';
import { chatTarget } from '../chat-models.ts';
import { markedPrivate, shownChats, type TitledChat } from '../chat-privacy.ts';
import {
  createChat,
  deleteChat,
  getChat,
  listChats,
  markChatRetained,
  touchEmptyChat,
  say,
  stopAnswer,
  waiting,
  watchAnswer,
  watchChatList
} from '../chats.ts';
import { record, trace } from '../diagnostics.ts';
import { listRows } from '../truth/list.ts';
import { chatUpdated } from '../watch/list-events.ts';
import { answerHandoff } from '../workflows/proposals.ts';
import { workerCapacity } from '../workflows/runtime.ts';
import { sidebarRuns } from '../workflows/sidebar.ts';
import { changeOf, confirmChange, declineChange, watchCalendarOffers } from '../live/calendar.ts';
import { calendarOffers, matches } from './calendar.ts';
import { companionActions, setupSchema, companion, startPhoneChat, folders } from './companion.ts';
import { mediaForChat, mediaChunk } from './media.ts';
import { chatFamily } from '../workflows/cascade.ts';
import { logApproval } from '../approval-history.ts';
import { finishWorkRequest, workRequest } from '../live/work-wait.ts';
import { assertActive } from './ledger.ts';
import { watchSavedReplies } from '../chats.ts';
import {
  alertChanges,
  alertMode,
  changeAlerts,
  inbox as readInbox,
  pairing,
  setPrimary,
  watchInbox
} from './inbox.ts';
import { mobileAlerts, replySeen, type AlertTransport } from './alerts.ts';
import { reviewCard, answerReview } from './reviews.ts';

// Leave room for the signed envelope and base64url encoding. Never cut a permission card.
const MAX_REPLY = 112 * 1024;
const chatId = z.uuid();
const revision = z.string().regex(/^[a-zA-Z0-9_-]{43}$/);
const request = z.discriminatedUnion('type', [
  ...awakeActions,
  ...repoActions,
  ...terminalActions,
  ...artifactActions,
  ...companionActions,
  ...alertChanges,
  z.strictObject({ type: z.literal('alerts.inbox') }),
  z.strictObject({ type: z.literal('alerts.primary') }),
  z.strictObject({ type: z.literal('alerts.test') }),
  z.strictObject({
    type: z.literal('alerts.set'),
    refresh: z.literal(true).optional(),
    mode: z.enum(['off', 'decisions', 'grouped', 'all']),
    previewKey: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional(),
    sandboxToken: z
      .string()
      .regex(/^(?:[0-9a-f]{2}){32,512}$/)
      .optional()
  }),
  z.strictObject({
    type: z.literal('alerts.activity'),
    token: z.string().regex(/^(?:[0-9a-f]{2}){32,512}$/),
    chatId: chatId.optional()
  }),
  z.strictObject({ type: z.literal('alerts.open'), handle: z.uuid() }),
  z.strictObject({
    type: z.literal('alerts.seen'),
    item: z.union([z.uuid(), z.string().regex(/^[\w-]{43}$/)])
  }),
  z.strictObject({
    type: z.literal('media.read'),
    chatId,
    mediaId: z.string().regex(/^[a-zA-Z0-9_-]{43}$/),
    offset: z
      .number()
      .int()
      .min(0)
      .max(256 * 1024 * 1024),
    page: z.number().int().min(1).max(1000).optional()
  }),
  z.strictObject({
    type: z.literal('chats.list'),
    known: z.strictObject({ chats: revision, folders: revision }).optional()
  }),
  z.strictObject({
    type: z.literal('chats.reviewDelete'),
    chatId,
    confirmedIds: z.array(chatId).min(1).max(256)
  }),
  z.strictObject({
    type: z.literal('chats.delete'),
    cleanup: z
      .strictObject({
        revision: z.string().regex(/^[a-f0-9]{64}$/),
        choices: z.array(z.enum(['keep', 'trash', 'permanent'])).max(256)
      })
      .optional(),
    chatId,
    confirmedIds: z.array(chatId).min(1).max(256)
  }),
  z.strictObject({ type: z.literal('chat.retain'), chatId }),
  z.strictObject({ type: z.literal('chats.read'), chatId, known: revision.optional() }),
  z.strictObject({
    type: z.literal('chats.send'),
    chatId: chatId.optional(),
    text: z.string().max(32000),
    setup: setupSchema.optional()
  }),
  z.strictObject({ type: z.literal('cancel_turn'), chatId, stopLine: z.uuid() }),
  z.strictObject({ type: z.literal('permits.list'), watch: z.literal(true).optional() }),
  z.strictObject({
    type: z.literal('permits.decide'),
    chatId,
    approvalId: z.string().regex(/^[\w-]{43}$/),
    decision: z.enum(['allow', 'deny']),
    proposalRevision: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    choice: z.number().int().nonnegative().optional(),
    confirmed: z.literal(true).optional(),
    replies: z
      .array(z.array(z.string().min(1).max(16000)).min(1).max(32))
      .min(1)
      .max(16)
      .optional()
  }),
  z.strictObject({ type: z.literal('tasks.list') }),
  z.strictObject({ type: z.literal('workflows.status') })
]);
const length = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
function within<T>(items: T[], budget = MAX_REPLY - 512) {
  const result: T[] = [];
  let bytes = 0;
  for (const item of items) {
    bytes += length(item) + 1;
    if (bytes > budget) break;
    result.push(item);
  }
  return result;
}

async function visible(ids: string[]) {
  if (!ids.length) return new Set<string>();
  const { rows } = await (
    await memory()
  ).db.query<TitledChat>(
    'select id,title_private from chats where archived_at is null and id=any($1::text[])',
    [ids]
  );
  const hidden = await markedPrivate(rows);
  return new Set(rows.map((row) => row.id).filter((id) => !hidden.has(id)));
}

// A single task can use the normal handoff review with no extra grants.
// Changes to project, mode, scope or permissions stay in the desktop review.
function handoff(ask: PermitAsk) {
  const batch = ask.chats;
  if (
    !batch ||
    batch.needsProject ||
    batch.requiresCopy ||
    batch.tasks.length !== 1 ||
    !ask.id.startsWith('handoff-')
  )
    return;
  const [task] = batch.tasks;
  if (task.preview || task.chain || task.sharedBranch || task.sourceTask) return;
  const agent = batch.specialists?.find((entry) => entry.id === task.agentId);
  if ((task.agentId && !agent) || agent?.provider === 'ACP') return;
  const detail = [
    agent?.label || batch.provider,
    batch.project,
    'Ask before changes. No new worktree or command access.',
    task.title,
    task.goal,
    agent?.instructions,
    task.brief
  ]
    .filter(Boolean)
    .join('\n\n');
  return {
    detail,
    selection: {
      selected: [0],
      worktrees: false,
      commands: false,
      autoSave: false,
      modes: ['ask'],
      gates: ['pause']
    }
  };
}

function card(ask: PermitAsk): Permit | undefined {
  if (
    !ask.chat ||
    !ask.once ||
    ask.cut ||
    ask.questions ||
    ask.recovered ||
    ask.setup ||
    ask.launch ||
    ask.upload
  )
    return;
  const local = ask.local;
  if (
    local &&
    !(
      local.nativeCommand ||
      local.macCommand ||
      local.command ||
      local.pages ||
      local.connectionWrite
    )
  )
    return;
  if (
    local?.commit ||
    local?.credential ||
    local?.setting ||
    local?.privatePreview ||
    local?.developer ||
    local?.pullRequest
  )
    return;
  const run = handoff(ask);
  if (ask.chats && !run) return;
  const title = run ? 'Start this agent run?' : local?.title || [ask.server, ask.tool].join(' · ');
  const detail =
    run?.detail ??
    [
      local?.detail,
      ask.connection?.label,
      ask.connection?.host,
      ...ask.fields.map(({ name, value }) => name + '\n' + value)
    ]
      .filter(Boolean)
      .join('\n\n');
  // Bind the signed decision to this precise card and one-time code. Keep the code on the Mac.
  const approvalId = createHash('sha256')
    .update(JSON.stringify([ask, title, detail, run?.selection]))
    .digest('base64url');
  const result = { approvalId, chatId: ask.chat, title, detail };
  if (length(result) <= MAX_REPLY) return result;
}

// Some reviews grant continuing access or require a desktop-only picker.
// Give the phone a status card with no decision token or private form fields.
function desktopReview(ask: PermitAsk): Permit | undefined {
  if (!ask.chat) return;
  const title = ask.questions
    ? 'A question needs your answer'
    : ask.local?.credential
      ? 'A credential needs review'
      : ask.local?.title || (ask.chats ? 'Review this agent run' : 'Permission needed');
  return {
    chatId: ask.chat,
    approvalId: createHash('sha256')
      .update('review:' + ask.id)
      .digest('base64url'),
    title: title.slice(0, 180),
    detail: 'Open this chat in Uuli on your computer to review the request.',
    review: 'desktop'
  };
}

function review(ask: PermitAsk) {
  const result = reviewCard(ask) ?? card(ask);
  return result && length(result) <= MAX_REPLY - 512 ? result : desktopReview(ask);
}

async function availableCards(extended = false) {
  const cards = [
    ...permitAsks()
      .map(extended ? review : card)
      .filter((item) => !!item),
    ...(await calendarOffers(undefined, extended)).map(({ permit }) => permit)
  ];
  const allowed = await visible(cards.map((item) => item.chatId));
  return within(cards.filter((item) => allowed.has(item.chatId)));
}

async function decide(
  action: Extract<Action, { type: 'permits.decide' }>,
  active: () => boolean,
  peer: string
) {
  if (action.decision !== 'allow' && action.decision !== 'deny') throw Error();
  const current = permitAsks().find(
    (item) => item.chat === action.chatId && reviewCard(item)?.approvalId === action.approvalId
  );
  if (current) {
    if (review(current)?.approvalId !== action.approvalId || !active()) throw Error();
    await answerReview(current, action, () =>
      verifyProposal(action.chatId, action.approvalId, action.proposalRevision, peer, active)
    );
    return { permits: await availableCards(true) };
  }
  if (action.confirmed || action.choice !== undefined || action.replies !== undefined)
    throw Error();
  const ask = permitAsks().find(
    (item) => item.chat === action.chatId && card(item)?.approvalId === action.approvalId
  );
  const allow = action.decision === 'allow';
  if (!ask) {
    const event = (await calendarOffers()).find(
      ({ permit }) => permit.chatId === action.chatId && permit.approvalId === action.approvalId
    );
    if (!event || !(await visible([action.chatId])).has(action.chatId)) throw Error();
    await assertActive(active);
    const change = changeOf(event.id);
    if (!change || !matches(change, action.approvalId)) throw Error();
    const ok = allow ? (await confirmChange(event.id)).ok : await declineChange(event.id);
    if (!ok) throw Error();
    return { permits: await availableCards() };
  }
  if (ask.chats) {
    const choice = handoff(ask);
    if (!choice) throw Error();
    const result = await answerHandoff(
      ask.id,
      ask.code,
      allow,
      allow ? choice.selection : undefined
    );
    if (result !== 'started' && result !== 'declined') throw Error();
  } else if (!answerPermit(ask.id, ask.code, allow)) throw Error();
  return { permits: await availableCards() };
}

// Convert transport JPEGs back to checked pixels for the normal desktop attachment path.
export async function phonePictures(files: Media[]) {
  if (files.length > 6 || files.reduce((n, f) => n + f.bytes.byteLength, 0) > MAX_BYTES)
    throw Error();
  const result: Media[] = [];
  let used = 0;
  for (const file of files) {
    if (file.mimeType !== 'image/jpeg') {
      result.push(file);
      used += file.bytes.byteLength;
    } else {
      if (file.bytes.length > 6_000_000 || file.bytes[0] !== 255 || file.bytes[1] !== 216)
        throw Error();
      // The installer strips native image libraries. Decode the bounded JPEG
      // in-process and pass only fresh PNG pixels to the attachment pipeline.
      const [{ decode }, { PNG }] = await Promise.all([import('jpeg-js'), import('pngjs')]);
      const image = decode(file.bytes, {
        maxResolutionInMP: (2048 * 2048) / 1_000_000,
        maxMemoryUsageInMB: 128,
        tolerantDecoding: false
      });
      if (!image.width || !image.height || image.width > 2048 || image.height > 2048) throw Error();
      const pixels = new PNG({ width: image.width, height: image.height });
      pixels.data = image.data;
      const bytes = PNG.sync.write(pixels);
      used += bytes.length;
      result.push({ filename: 'item.png', mimeType: 'image/png', bytes });
    }
    if (used > MAX_BYTES) throw Error();
  }
  return result;
}

const extensions = new Map([
  ['image/png', 'png'],
  ['application/pdf', 'pdf'],
  ['text/plain', 'txt'],
  ['text/markdown', 'md']
]);

export function attachmentRequest(text: string, files: Media[]) {
  if (!files.length || files.length > 6 || /\[#(?:Image|File) \d+\]/.test(text)) throw Error();
  const body = new FormData();
  const labels: string[] = [];
  let total = 0;
  for (const file of files) {
    const ext = extensions.get(file.mimeType);
    const n = file.bytes.byteLength;
    total += n;
    if (!ext || !n || n > 25 * 1024 * 1024 || total > MAX_BYTES) throw Error();
    const marker: string = '[#' + (ext === 'png' ? 'Image ' : 'File ') + (labels.length + 1) + ']';
    // Filenames, paths and headers from the phone are never used as local paths.
    body.set(
      marker,
      new Blob([Uint8Array.from(file.bytes)], { type: file.mimeType }),
      'item.' + ext
    );
    labels.push(marker);
  }
  body.set('text', [text.trim(), ...labels].filter(Boolean).join('\n'));
  return new Request('http://localhost/api/chats', { method: 'POST', body });
}

type Stream = (value: Progress) => void;
type Wake = (device: string, kind: 'approval' | 'reply') => Promise<void>;
type Access = (peer?: Peer) => boolean;

async function chatList() {
  const rows = await shownChats(await listChats());
  const archived = archivedFamilies(rows);
  const available = within(await folders(), MAX_REPLY / 2);
  const chats = within(
    rows
      .filter(
        (row) =>
          !row.private &&
          !archived.has(row.id) &&
          (hasStoredActivity(row) || waiting(row.id).thinking)
      )
      .map((row) => ({
        chatId: row.id,
        title: row.title,
        ...(row.folder_id ? { folder: row.folder_id } : {}),
        ...(row.context?.startsWith('agent:')
          ? { agent: row.context.slice(6) }
          : row.agentId
            ? { agent: row.agentId }
            : {}),
        ...(row.context?.startsWith('handoff:')
          ? { parentChatId: row.context.slice('handoff:'.length) }
          : {})
      })),
    MAX_REPLY - length(available) - 512
  );
  // Only link to a parent that survived privacy checks and the reply size limit.
  const listed = new Map(chats.map((chat) => [chat.chatId, chat]));
  for (const chat of chats) {
    if (!chat.parentChatId) continue;
    const parent = listed.get(chat.parentChatId);
    if (!parent || parent === chat || parent.folder !== chat.folder) delete chat.parentChatId;
  }
  return { chats, folders: available };
}

type ChatList = Awaited<ReturnType<typeof chatList>>;
function listKeys(list: ChatList) {
  return { chats: fingerprints(list.chats), folders: fingerprints(list.folders) };
}
type ListKeys = ReturnType<typeof listKeys>;
function listChanges(previous: ListKeys, next: ListKeys, list: ChatList) {
  const delta = {
    chats: changes(previous.chats, next.chats, list.chats),
    folders: changes(previous.folders, next.folders, list.folders)
  };
  return length({ listDelta: delta }) < length(list) ? delta : undefined;
}

export function desktopBridge(
  active: Access,
  wake: Wake,
  transport?: AlertTransport,
  origin: 'direct' | 'relay' = 'direct'
) {
  const peerKey = (id: string) => origin + ':' + id;
  const power = phoneAwake(transport, (peer) => ready(peer));
  const bridgeId = randomUUID();
  const generations = new Map<string, number>();
  // A reconnect must not revive an old, in-flight working copy or terminal request.
  function invalidate(id: string) {
    generations.set(id, (generations.get(id) ?? 0) + 1);
    power.forget(id);
    disconnectTerminal(peerKey(id));
  }
  const watching = new Map<string, { chatId: string; stop: () => void; progress: Stream }>();
  const turns = new Map<string, Set<AbortController>>();
  let seen = new Set(permitAsks().map((a) => a.id));
  let closed = false;
  const ready = (peer?: Peer) => !closed && active(peer);
  const alerts = transport
    ? mobileAlerts(transport, ready, visible, () => availableCards(true))
    : undefined;
  // One filtered snapshot per burst, shared by the phones on this transport.
  const sidebars = new Map<
    string,
    { peer: Peer; progress: Stream; incremental: boolean; last?: ListKeys }
  >();
  // Keep at most one list and one thread per paired phone across reconnects.
  const lists = new Map<string, ListKeys>();
  const threads = new Map<string, { id: string; messages: ReturnType<typeof fingerprints> }>();
  let listTimer: ReturnType<typeof setTimeout> | undefined;
  let listVersion = 0;
  const offList = watchChatList(() => {
    if (closed || !sidebars.size) return;
    const version = ++listVersion;
    clearTimeout(listTimer);
    listTimer = setTimeout(async () => {
      try {
        const list = await chatList();
        if (closed || version !== listVersion) return;
        await assertActive(ready);
        const next = listKeys(list);
        for (const sub of sidebars.values()) {
          if (version !== listVersion || !ready(sub.peer)) continue;
          const previous = sub.last;
          if (
            previous &&
            previous.chats.revision === next.chats.revision &&
            previous.folders.revision === next.folders.revision
          )
            continue;
          const listDelta = sub.incremental && previous && listChanges(previous, next, list);
          sub.last = next;
          lists.set(sub.peer.deviceId, next);
          sub.progress({ chatId: '', ...(listDelta ? { listDelta } : { chatList: list }) });
        }
      } catch {
        if (!closed) record('phone.action', { operation: 'request', outcome: 'blocked' }, 'warn');
      }
    }, 100);
  });
  const notify = (device: string, kind: 'approval' | 'reply') => {
    if (!alerts && ready())
      void wake(device, kind).catch(() =>
        record('phone.action', { operation: 'push', outcome: 'failed' }, 'warn')
      );
  };
  // This subscription outlives the selected turn. A worker can ask while
  // the phone is reading the parent chat or another tab entirely.
  const inboxes = new Map<string, { peer: Peer; progress: Stream; last?: string }>();
  // Coalesce notifications. Only clients that requested Inbox understand this
  // progress event. Fetch the filtered snapshot over the current paired link.
  const readers = new Set<string>();
  let changed: ReturnType<typeof setTimeout> | undefined;
  function tellReaders() {
    if (closed || changed || !readers.size) return;
    changed = setTimeout(() => {
      changed = undefined;
      for (const id of readers) {
        const sub = inboxes.get(id);
        if (sub && ready(sub.peer)) sub.progress({ chatId: '', inboxChanged: true });
      }
    }, 120);
  }
  const stopUpdates = watchInbox(tellReaders);
  const stopReplies = watchSavedReplies(tellReaders);
  const stopChanges = watchChatList(tellReaders);
  let generation = 0;
  const fingerprint = (items: Permit[]) => items.map((item) => item.approvalId).join(',');
  function inboxChanged() {
    const current = ++generation;
    if (!inboxes.size && !alerts) return;
    void availableCards(true)
      .then(async (permits) => {
        if (closed || current !== generation) return;
        await assertActive(ready);
        alerts?.update(permits);
        const next = fingerprint(permits);
        for (const inbox of inboxes.values()) {
          if (current !== generation || !ready(inbox.peer) || inbox.last === next) continue;
          inbox.last = next;
          inbox.progress({ chatId: '', permits });
        }
      })
      .catch(() => record('phone.action', { operation: 'approval', outcome: 'blocked' }, 'warn'));
  }
  const off = watchPermits((asks) => {
    inboxChanged();
    const fresh = asks
      .filter((ask) => !seen.has(ask.id))
      .map(card)
      .filter((item) => !!item);
    seen = new Set(asks.map((a) => a.id));
    announce(fresh);
  });
  const offCalendar = watchCalendarOffers((id) => {
    inboxChanged();
    void calendarOffers(id)
      .then((items) => announce(items.map(({ permit }) => permit)))
      .catch(() => record('phone.action', { operation: 'approval', outcome: 'blocked' }, 'warn'));
  });
  function announce(fresh: Permit[]) {
    if (!fresh.length) return;
    void visible(fresh.map((item) => item.chatId))
      .then((allowed) => {
        for (const permit of fresh) {
          if (!ready() || !allowed.has(permit.chatId)) continue;
          for (const [device, sub] of watching) {
            if (!inboxes.has(device) && sub.chatId === permit.chatId)
              sub.progress({ chatId: permit.chatId, permit });
          }
          notify('*', 'approval');
        }
      })
      .catch(() => record('phone.action', { operation: 'approval', outcome: 'blocked' }, 'warn'));
  }

  function unsubscribe(device: string) {
    watching.get(device)?.stop();
    watching.delete(device);
  }
  function disconnect(device: string) {
    invalidate(device);
    sidebars.delete(device);
    inboxes.delete(device);
    readers.delete(device);
    unsubscribe(device);
  }
  const watches = new Map<string, ReturnType<typeof setTimeout>>();
  function untrack(id: string) {
    clearTimeout(watches.get(id));
    watches.delete(id);
  }
  function follow(peer: Peer, token: string, chat?: string) {
    const sender = transport?.sandbox;
    if (!sender) throw Error();
    const id = peer.deviceId;
    sender.track(id, token);
    const update = sender.update;
    untrack(id);
    const expires = Date.now() + 8 * 3600000;
    let last = -1,
      refresh = 0;
    function schedule() {
      const timer = setTimeout(async () => {
        const valid = () => watches.get(id) === timer && ready(peer);
        if (!valid()) return;
        try {
          await assertActive(valid);
          const count = Math.min(99, (await availableCards(true)).length);
          const busy = chat && (await visible([chat])).has(chat) && waiting(chat).thinking;
          if (!valid()) return;
          const end = Date.now() >= expires || (!count && !busy);
          if (end || count !== last || Date.now() >= refresh) {
            await update(id, end ? null : count);
            if (!valid()) return;
            if (end) {
              untrack(id);
              return;
            }
            last = count;
            refresh = Date.now() + 75000;
          }
        } catch {
          if (valid()) untrack(id);
          return;
        }
        if (valid()) schedule();
      }, 4000);
      watches.set(id, timer);
    }
    schedule();
  }
  function forget(device: string) {
    untrack(device);
    disconnect(device);
    disconnectTerminal(peerKey(device), true);
    lists.delete(device);
    threads.delete(device);
    if (!closed) alerts?.forget(device);
    for (const turn of turns.get(device) ?? []) turn.abort();
    turns.delete(device);
  }
  function subscribe(peer: Peer, chatId: string, progress: Stream) {
    const id = peer.deviceId;
    unsubscribe(id);
    // Send one stop handle per turn. The phone animates its own thinking
    // indicator and reads the saved reply once, even for a long answer.
    let lastLine: string | undefined;
    let posted = 0;
    let delivering = Promise.resolve();
    let stopped = false;
    const publish = (value: Progress) => {
      if (ready(peer)) progress(value);
    };
    const stop = watchAnswer(chatId, (view) => {
      if (!view) {
        unsubscribe(id);
        publish({ chatId, done: true });
        return;
      }
      const line = view.stopLine;
      if (!line) return;
      const first = line !== lastLine;
      if (first) posted = 0;
      const updates = (view.updates ?? []).slice(posted).map((u) => u.text.slice(0, 2000));
      if (!first && !updates.length) return;
      lastLine = line;
      posted += updates.length;
      // Only explicit, user-facing provider updates. Never token drafts, tool
      // steps, or internal prompts. Serialize visibility checks so posts keep order.
      delivering = delivering
        .then(async () => {
          if (stopped || line !== lastLine) return;
          const allowed = await visible([chatId]);
          if (stopped || line !== lastLine) return;
          if (allowed.has(chatId))
            publish({
              chatId,
              ...(first ? { stopLine: line, queueDepth: waiting(chatId).queued.length } : {}),
              ...(updates.length ? { updates } : {})
            });
          else unsubscribe(id);
        })
        .catch(() => {
          if (!stopped) unsubscribe(id);
        });
    });
    if (stop)
      watching.set(id, {
        chatId,
        stop: () => {
          stopped = true;
          stop();
        },
        progress: publish
      });
    return !!stop;
  }

  async function submit(
    peer: Peer,
    chatId: string,
    text: string,
    files: Media[],
    progress: Stream
  ) {
    const target = await chatTarget(chatId);
    const controller = new AbortController();
    const requests = turns.get(peer.deviceId) ?? new Set<AbortController>();
    if (requests.size >= 10) throw Error();
    requests.add(controller);
    turns.set(peer.deviceId, requests);
    const accepted = Promise.withResolvers<void>();
    let saved = false;
    let queueDepth = 0;
    async function ask(question: string, attachments?: ChatAttachment[]) {
      await assertActive(() => ready(peer));
      return say(chatId, question, {
        target,
        attachments,
        signal: controller.signal,
        onAccepted() {
          saved = true;
          queueDepth = waiting(chatId).queued.length;
          chatUpdated();
          if (ready(peer) && (!queueDepth || watching.get(peer.deviceId)?.chatId !== chatId))
            subscribe(peer, chatId, progress);
          accepted.resolve();
        }
      });
    }
    const done = withChatTarget(target, async () =>
      files.length
        ? withAttachments(
            attachmentRequest(text, await phonePictures(files)),
            (question, _now, attachments) => ask(question, attachments)
          )
        : ask(text)
    );
    void done
      .then((result) => {
        if (!saved || !result) accepted.reject(Error());
        if (result && ready(peer)) notify(peer.deviceId, 'reply');
      })
      .catch(() => {
        accepted.reject(Error());
        record('phone.action', { operation: 'chat', outcome: 'failed' }, 'warn');
      })
      .finally(() => {
        requests.delete(controller);
        if (saved) chatUpdated();
      });
    await accepted.promise;
    return { chatId, queued: true, ...(queueDepth ? { queueDepth } : {}) };
  }

  async function dispatch(
    action: Action,
    files: Media[],
    progress: Stream,
    peer: Peer
  ): Promise<Result> {
    const connectionGeneration = generations.get(peer.deviceId);
    const live = () => ready(peer) && generations.get(peer.deviceId) === connectionGeneration;
    await assertActive(live);
    if (action.type !== 'chats.send' && files.length) throw Error();
    if ('chatId' in action && action.chatId !== undefined) {
      if (!(await visible([action.chatId])).has(action.chatId)) throw Error();
      await assertActive(() => ready(peer));
    }
    switch (action.type) {
      case 'awake.status':
      case 'awake.change':
      case 'awake.reminders':
        return power.request(peer, action, () => assertActive(live));
      case 'repo.changes':
      case 'repo.diff':
      case 'repo.files':
      case 'repo.read':
      case 'repo.change':
      case 'repo.revert':
        await assertActive(live);
        return repoAction(
          action,
          live,
          [bridgeId, peerKey(peer.deviceId), connectionGeneration ?? 0].join(':')
        );
      case 'terminal.challenge':
      case 'terminal.start':
      case 'terminal.cancel':
      case 'terminal.read':
      case 'terminal.control':
      case 'terminal.end':
      case 'terminal.write':
      case 'terminal.release':
        await assertActive(live);
        return phoneTerminal(action, peerKey(peer.deviceId), live, peer.identityPubKey);
      case 'alerts.inbox':
        readers.add(peer.deviceId);
        return {
          inbox: await readInbox(
            peer,
            transport?.peers() ?? [],
            await availableCards(true),
            visible
          )
        };
      case 'alerts.primary':
        if (!alerts || (await alertMode(peer)) === 'off') throw Error();
        await assertActive(live);
        await setPrimary(pairing(peer));
        return {};
      case 'alerts.pause':
      case 'alerts.quiet':
      case 'alerts.mute':
        if (!alerts && action.type !== 'alerts.mute') throw Error();
        await changeAlerts(action, live);
        return {};
      case 'alerts.test':
        if (!transport?.sandbox) throw Error();
        await transport.sandbox.test(peer.deviceId);
        return {};
      case 'alerts.activity':
        follow(peer, action.token, action.chatId);
        return {};
      case 'alerts.set':
        if (!action.sandboxToken) untrack(peer.deviceId);
        if (!alerts) throw Error();
        return alerts.action(peer, action);
      case 'alerts.seen': {
        const {
          rows: [row]
        } = await (
          await memory()
        ).db.query<{ chat_id: string }>(
          'select chat_id from chat_messages where id=$1 and inbox_unread',
          [action.item]
        );
        if (row && (await visible([row.chat_id])).has(row.chat_id)) {
          await assertActive(live);
          await replySeen(action.item);
          return {};
        }
        return alerts ? alerts.action(peer, action) : {};
      }
      case 'alerts.open':
        if (power.matches(peer, action.handle)) return { timerReminder: true };
        if (!alerts) throw Error();
        return alerts.action(peer, action);
      case 'artifacts.list':
      case 'artifacts.versions':
      case 'artifacts.draft':
      case 'artifacts.project':
      case 'artifacts.export':
      case 'artifacts.save':
      case 'artifacts.read':
      case 'artifacts.sync':
      case 'artifacts.remove':
        return artifacts(action, () => ready(peer), 'phone');
      case 'chats.list': {
        const previous = lists.get(peer.deviceId);
        const sub = {
          peer,
          progress,
          incremental: !!action.known,
          last: undefined as ListKeys | undefined
        };
        sidebars.set(peer.deviceId, sub);
        const list = await chatList();
        const next = listKeys(list);
        if (!sub.last && sidebars.get(peer.deviceId) === sub && ready(peer)) {
          sub.last = next;
          lists.set(peer.deviceId, next);
        }
        const listDelta =
          previous &&
          previous.chats.revision === action.known?.chats &&
          previous.folders.revision === action.known.folders &&
          listChanges(previous, next, list);
        return {
          ...(listDelta ? { listDelta } : list),
          incrementalChats: true,
          canDeleteChats: true,
          canKeepAwake: true,
          liveApprovals: true,
          hasInbox: true,
          ...(alerts ? { alerts: true } : {}),
          ...(transport?.sandbox ? { sandboxPush: true, canTestPush: true } : {})
        };
      }
      case 'chats.reviewDelete':
      case 'chats.delete': {
        const confirmed = new Set(action.confirmedIds);
        const listed = new Set((await chatList()).chats.map((c) => c.chatId));
        if (
          !confirmed.has(action.chatId) ||
          confirmed.size !== action.confirmedIds.length ||
          action.confirmedIds.some((id) => !listed.has(id))
        )
          throw Error();
        const rootId = action.chatId;
        const db = (await memory()).db;
        const busy = (id: string) => waiting(id).thinking;
        async function checkSelection() {
          const { ids } = await chatFamily(db, [rootId], 'delete');
          if (
            ids.length !== confirmed.size ||
            ids.some((id) => !confirmed.has(id) || busy(id)) ||
            (await visible(ids)).size !== ids.length
          )
            throw Error();
          await assertActive(() => ready(peer));
        }
        await checkSelection();
        const { reviewChatTrees, cleanChatTree } = await import('../live/worktree.ts');
        const trees = await reviewChatTrees(action.confirmedIds, busy);
        if (trees.length > 256) throw Error();
        // Bind choices to the ordered desktop review. No paths or cleanup tokens leave this host.
        const revision = createHash('sha256')
          .update(JSON.stringify([peer.deviceId, action.chatId, action.confirmedIds, trees]))
          .digest('hex');
        if (action.type === 'chats.reviewDelete')
          return {
            deleteReview: {
              revision,
              trees: trees.map((t) => ({
                name: t.name,
                active: t.active,
                ...('reason' in t ? { reason: t.reason } : { dirty: t.dirty, orphan: t.orphan })
              }))
            }
          };
        const cleanup = action.cleanup;
        // Older clients may delete ordinary chats, but must never skip a worktree review.
        if (!cleanup && trees.length) throw Error();
        let cleanupWarning: string | undefined;
        if (cleanup) {
          if (
            cleanup.revision !== revision ||
            cleanup.choices.length !== trees.length ||
            trees.some((t, i) => 'reason' in t && cleanup.choices[i] !== 'keep')
          )
            throw Error();
          for (const [i, t] of trees.entries()) {
            const mode = cleanup.choices[i];
            if (mode === 'keep' || 'reason' in t) continue;
            await checkSelection();
            const result = await cleanChatTree(
              t.chats,
              t.name,
              mode,
              mode === 'trash' ? t.token : t.deleteToken,
              (id) => busy(id) || !ready(peer)
            );
            if (!result.ok) throw Error();
            for (const { chat, id } of result.sessions) {
              finishWorkRequest(chat, workRequest(chat, 'commands', id), null);
              await logApproval(chat, 'work-session', 'revoked', 'session');
            }
            for (const id of t.chats)
              await logApproval(
                id,
                mode === 'trash' ? 'trash-worktree' : 'delete-worktree',
                'allowed',
                'once'
              );
            if (result.warning) cleanupWarning = result.warning;
          }
        }
        await assertActive(() => ready(peer));
        await deleteChat(action.chatId, {
          async check(tx, ids) {
            if (ids.length !== confirmed.size || ids.some((id) => !confirmed.has(id)))
              throw Error();
            const { rows } = await tx.query<TitledChat>(
              'select id,title_private from chats where archived_at is null and id=any($1::text[])',
              [ids]
            );
            if (
              rows.length !== ids.length ||
              (await markedPrivate(rows, tx)).size ||
              ids.some((id) => waiting(id).thinking) ||
              !ready(peer)
            )
              throw Error();
          }
        });
        chatUpdated();
        return { deletedChatIds: action.confirmedIds, cleanupWarning };
      }
      case 'chat.retain':
        await markChatRetained(action.chatId);
        return {};
      case 'chats.read': {
        const last = threads.get(peer.deviceId);
        if (last && last.id !== action.chatId) invalidate(peer.deviceId);
        const found = await getChat(action.chatId);
        if (!found) throw Error();
        if (!found.messages.length) await touchEmptyChat(action.chatId);
        const lines = found.messages.filter((line) => !line.trail?.internalPrompt).slice(-100);
        const attachments = await mediaForChat(action.chatId, lines);
        const messages = lines.map<Message>(({ id, role, text, trail, inbox_unread }) => ({
          ...(role === 'uuli' && trail?.profileReply
            ? { agent: null }
            : role === 'uuli' &&
                trail?.guest?.id &&
                trail.guest.folder === (found.chat.folder_id ?? '')
              ? { agent: trail.guest.id }
              : {}),
          ...(attachments.has(id) ? { media: attachments.get(id) } : {}),
          ...(trail?.posts?.length || trail?.updates?.length
            ? {
                updates: [...(trail.posts ?? []), ...(trail.updates ?? [])]
                  .slice(-12)
                  .map((u) => u.text.slice(0, 1600))
              }
            : {}),
          role: role === 'you' ? 'user' : 'assistant',
          ...((readers.has(peer.deviceId) ? inbox_unread : alerts) && role === 'uuli'
            ? { replyId: id }
            : {}),
          text: text.length > 18000 ? text.slice(0, 18000) + '…' : text
        }));
        await assertActive(() => ready(peer));
        const rows = within(messages.reverse()).reverse();
        const next = fingerprints(rows);
        const previous = threads.get(peer.deviceId);
        threads.set(peer.deviceId, { id: action.chatId, messages: next });
        const delta =
          previous?.id === action.chatId &&
          previous.messages.revision === action.known &&
          changes(previous.messages, next, rows);
        const queued = subscribe(peer, action.chatId, progress);
        const agent = found.chat.context?.startsWith('agent:')
          ? found.chat.context.slice(6)
          : undefined;
        return {
          chatId: action.chatId,
          ...(await repoSummary(action.chatId).catch(() => ({}))),
          ...(agent ? { agent } : {}),
          ...(delta && length({ messageDelta: delta }) < length({ messages: rows })
            ? { messageDelta: delta }
            : { messages: rows }),
          ...(queued ? { queueDepth: waiting(action.chatId).queued.length } : {}),
          queued
        };
      }
      case 'chats.send': {
        const text = action.text.trim();
        if ((!text && !files.length) || text.includes('\0') || text.length > 32000) throw Error();
        if (action.chatId && action.setup) throw Error();
        const id =
          action.chatId ??
          (action.setup
            ? await startPhoneChat(action.setup, () => ready(peer))
            : (await createChat({})).id);
        return submit(peer, id, text, files, progress);
      }
      case 'media.read':
        return mediaChunk(action.chatId, action.mediaId, action.offset, action.page);
      case 'permits.list': {
        if (!action.watch) return { permits: await availableCards() };
        const current = generation;
        const inbox = { peer, progress, last: undefined as string | undefined };
        inboxes.set(peer.deviceId, inbox);
        const permits = await availableCards(true);
        if (generation === current) inbox.last = fingerprint(permits);
        return { permits };
      }
      case 'permits.decide':
        return decide(
          action,
          live,
          [bridgeId, peerKey(peer.deviceId), connectionGeneration ?? 0].join(':')
        );
      case 'cancel_turn':
        if (!action.stopLine || !stopAnswer(action.chatId, action.stopLine)) throw Error();
        return {};
      case 'tasks.list': {
        const tasks = await listRows({ status: 'open', unsure: true }, { now: new Date() });
        return { tasks: within(tasks.slice(0, 100).map((task) => task.title)) };
      }
      case 'workflows.status': {
        const mem = await memory();
        const runs = await sidebarRuns(
          mem.db,
          {
            limit: (await mem.getSetting<number>('maxConcurrentWorkers')) ?? 3,
            ...workerCapacity()
          },
          null
        );
        const allowed = await visible(
          runs.flatMap((r) => [r.parent, ...(r.child ? [r.child] : [])])
        );
        const shown = runs
          .filter((r) => allowed.has(r.parent))
          .slice(-50)
          .reverse();
        return {
          runs: shown.map((r) => ({
            chatId: r.child && allowed.has(r.child) ? r.child : r.parent,
            title: r.title.slice(0, 180),
            status: r.runstate.replaceAll('_', ' '),
            agent: r.stages[r.idx]?.agent,
            stage: r.stages[r.idx]?.name?.slice(0, 180)
          })),
          workflows: shown.map(
            (r) => r.title.slice(0, 180) + ' · ' + r.runstate.replaceAll('_', ' ')
          )
        };
      }
      default:
        return companion(action, () => ready(peer), visible);
    }
  }

  return {
    resumeAlerts: () =>
      alerts
        ?.resume()
        .catch(() => record('phone.action', { operation: 'push', outcome: 'failed' }, 'warn')),
    forget,
    unsubscribe: disconnect,
    action(action: Action, files: Media[], progress: Stream, peer: Peer) {
      return trace(async () => {
        const operation =
          action.type === 'permits.decide'
            ? 'approval'
            : action.type === 'chats.send'
              ? 'chat'
              : 'request';
        try {
          const result = await dispatch(request.parse(action), files, progress, peer);
          await assertActive(() => ready(peer));
          if (result.board) result.board = within(result.board);
          if (length(result) > MAX_REPLY) throw Error();
          record('phone.action', { operation, outcome: 'ok' });
          return result;
        } catch {
          record('phone.action', { operation, outcome: 'blocked' }, 'warn');
          throw Error('Phone request refused');
        }
      });
    },
    close() {
      closed = true;
      disconnectTerminal();
      generations.clear();
      off();
      offCalendar();
      offList();
      clearTimeout(listTimer);
      sidebars.clear();
      lists.clear();
      threads.clear();
      for (const id of watches.keys()) untrack(id);
      alerts?.close();
      power.close();
      clearTimeout(changed);
      readers.clear();
      stopReplies();
      stopUpdates();
      stopChanges();
      inboxes.clear();
      for (const device of watching.keys()) unsubscribe(device);
      for (const device of turns.keys()) forget(device);
    }
  };
}
