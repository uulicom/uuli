import { reviewedChains } from '../workflows/chain-schema.ts';
import { isPullStep } from '../../chats/pull-status.ts';
import { validReplies } from './questions.ts';
import { permitAudit } from '../approval-history.ts';
import { scope as diagnosticScope, resume, span, record } from '../diagnostics.ts';
// Your AI's tools ask you first: a tool from the user's own MCP servers runs only after they allow
// it. A yes holds for that tool in that chat until someone else's words enter the chat after it,
// or a call names a target the yes did not show (a recipient, an address, a path). Claude Code
// asks Uuli through `--permission-prompt-tool` (the `uuli-ask` server, `permit-server.ts`); Uuli
// shows a card where the call came from and waits for the answer. No answer within
// `PERMIT_WAIT_MS`, or the call ending, is no.
// docs/decisions/2026-12-10_your-ais-tools-ask-you-first.md
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  PERMIT_WAIT_MS,
  permitWait,
  type ChatSetup,
  type PermitAsk,
  type PermitField
} from '#lib/permits/types.ts';
import { PERMIT_SERVER } from '../agent-tools.ts';
import { othersCount, othersEntered } from '../live/taint.ts';
import { localUrl } from '../live/turn.ts';

/** How long a card waits for the user before it counts as no. */
export { PERMIT_WAIT_MS };

/** The most characters of a tool's input a card carries; the rest is cut and said so. */
const SHOWN_CHARS = 100_000;

/** The most chats whose allowed tools are kept; the oldest is forgotten first. */
const KEPT_SCOPES = 500;

/** Who the card is for and where it shows. */
export interface PermitScope {
  sessionId?: string;
  cancelQuestion?: () => void;
  line?: string;
  question?: string;
  confirmed?: (text: string) => void;
  blocked?: (text: string) => void;
  decision?: (text: string) => void;
  /** What one yes covers: `chat:<id>` for a chat, a new one per call for Make and a Change. */
  scope: string;
  /** The chat it shows in, when the call is a chat's. */
  chat: string | null;
  /** Where the call came from, in the user's words: "A chat", "Make something". */
  where: string;
}

/** One call to the AI that may ask: its token, and the names of the servers it was given. */
export interface PermitCall extends PermitScope {
  developer?: boolean;
  writes?: import('./connector-writes.ts').ConnectorWrites;
  diagnostics?: ReturnType<typeof diagnosticScope>;
  readonly token: string;
  /** The login's server names as Claude was given them, for the card's words. */
  readonly servers: readonly string[];
  once?: boolean;
  closed: boolean;
}

/** What Claude Code is told: run the tool as asked, or do not. */
export type PermitDecision =
  | { behavior: 'allow'; updatedInput: Record<string, unknown> }
  | { behavior: 'deny'; message: string };

/** Said to the AI when the user did not allow a tool. */
export const NOT_ALLOWED =
  'The user did not allow this tool just now. Do not try it again in this answer; tell them what you would have done.';
/** Said to the AI when the card waited past its time or the call ended. */
export const NO_ANSWER =
  'The user did not answer in time, so the tool did not run. Do not try it again in this answer; tell them what you would have done.';
/** Said to the AI for a tool that is not one of the user's own. */
export const NOT_THEIRS = "Only the user's own connected tools may run here.";

export interface ConnectionPermission {
  id: string;
  display: NonNullable<PermitAsk['connection']>;
  allowed: () => Promise<boolean>;
  save: (stillPending: () => boolean) => Promise<boolean>;
}

export type SavePermission = (pending: () => boolean, chatOnly: boolean) => Promise<boolean>;

interface Pending {
  renew?: () => boolean;
  credential?: (selection: unknown) => boolean;
  reply?: (answers: string[][]) => void;
  connection?: ConnectionPermission;
  saveLocal?: SavePermission;
  saving?: boolean;

  view: PermitAsk;
  call: PermitCall;
  /** The tool's full name, as Claude gave it. */
  name: string;
  /** What the call reaches (`targetsOf`): a yes covers these and no others. */
  targets: Set<string>;
  settle: (
    allow: boolean,
    why?: string,
    launchScope?: 'chat' | 'always',
    saved?: 'chat' | 'always'
  ) => void;
}

// On globalThis, so a code reload in development does not drop a call that is waiting.
const state = ((globalThis as { uuliPermits?: PermitState }).uuliPermits ??= {
  calls: new Map(),
  pending: new Map(),
  allowed: new Map(),
  watchers: new Set()
});

interface PermitState {
  calls: Map<string, PermitCall>;
  pending: Map<string, Pending>;
  /** Each scope's allowed tools, by full name; oldest scope first. */
  allowed: Map<string, Map<string, Allowed>>;
  watchers: Set<(asks: PermitAsk[]) => void>;
}

/**
 * One tool's yes in one scope: how many times someone else's words had entered the scope when it
 * was given or last ran (`othersCount`), and the targets its card showed (`targetsOf`).
 */
interface Allowed {
  at: number;
  targets: Set<string>;
}

/**
 * Words of a field's name that make its value a target: who or where a call reaches. Read from
 * the tool's own field names, split at "_", "-" and capitals, never from what a value says.
 */
const TARGET_WORDS = new Set([
  'to',
  'cc',
  'bcc',
  'recipient',
  'recipients',
  'email',
  'emails',
  'address',
  'addresses',
  'phone',
  'number',
  'channel',
  'channels',
  'chat',
  'conversation',
  'thread',
  'user',
  'users',
  'member',
  'members',
  'attendee',
  'attendees',
  'invitee',
  'invitees',
  'participant',
  'participants',
  'guest',
  'guests',
  'url',
  'uri',
  'href',
  'link',
  'webhook',
  'endpoint',
  'host',
  'domain',
  'destination',
  'target',
  'repo',
  'repository',
  'owner',
  'account',
  'path',
  'file',
  'folder',
  'directory',
  'dir'
]);

/** A field name's words: "recipientEmail", "to_address" and "cc-list" split as a person reads them. */
const nameWords = (key: string): string[] =>
  key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

const EMAIL = /[^\s@<>"'(),;:]+@[^\s@<>"'(),;:]+\.[a-z]{2,}/gi;
const WEB = /\bhttps?:\/\/[^\s<>"')]+/gi;

/**
 * Every target a call's input names: each value under a field whose name is a target word, at any
 * depth, and each email address and web host anywhere in it. Compared as written, lower case.
 */
export function targetsOf(input: unknown): Set<string> {
  const out = new Set<string>();
  const add = (v: string) => {
    const t = v.trim().toLowerCase();
    if (t) out.add(t);
  };
  const walk = (v: unknown, target: boolean, depth: number) => {
    if (depth > 8 || v === null || v === undefined) return;
    if (typeof v === 'string') {
      if (target) add(v);
      for (const m of v.matchAll(EMAIL)) add(m[0]);
      for (const m of v.matchAll(WEB)) {
        const host = URL.parse(m[0])?.hostname;
        if (host) add(host);
      }
      return;
    }
    if (typeof v === 'number' || typeof v === 'boolean') {
      if (target) add(String(v));
      return;
    }
    if (Array.isArray(v)) {
      for (const x of v) walk(x, target, depth + 1);
      return;
    }
    if (typeof v === 'object')
      for (const [k, x] of Object.entries(v as Record<string, unknown>))
        walk(x, target || nameWords(k).some((w) => TARGET_WORDS.has(w)), depth + 1);
  };
  walk(input, false, 0);
  return out;
}

/** Whether a call's targets are all among those a yes showed. */
const within = (targets: Set<string>, allowed: Set<string>): boolean =>
  [...targets].every((t) => allowed.has(t));

const keyOf = (token: string) => createHash('sha256').update(token).digest('hex');

/** Where Claude reaches Uuli's asking server: the app's own port. */
export const permitUrl = (): string => localUrl().replace(/\/mcp\/local$/, '/mcp/ask');

/** Opens a call that may ask, with a token made for it alone. */
export function openPermitCall(
  scope: PermitScope,
  servers: readonly string[],
  once = false
): PermitCall {
  const call: PermitCall = {
    ...scope,
    diagnostics: diagnosticScope(),
    token: randomBytes(32).toString('base64url'),
    servers: [...servers],
    once,
    closed: false
  };
  state.calls.set(keyOf(call.token), call);
  return call;
}

/** Ends a call: its token answers nothing, and every card it still shows counts as no. */
export function closePermitCall(call: PermitCall): void {
  call.closed = true;
  state.calls.delete(keyOf(call.token));
  for (const p of [...state.pending.values()]) if (p.call === call) p.settle(false, NO_ANSWER);
}

// A deleted chat cannot answer, including through an older HUD card.
export function closeChatPermits(chat: string) {
  for (const call of state.calls.values()) if (call.chat === chat) closePermitCall(call);
  forgetPermits('chat:' + chat);
}

/** The open call this bearer token belongs to, or null. */
export function permitCallOf(token: string): PermitCall | null {
  if (!token) return null;
  const call = state.calls.get(keyOf(token));
  return call && !call.closed ? call : null;
}

/**
 * The server and tool a full name means: one of the call's servers when it names one (Claude
 * writes each character outside letters, digits, `_` and `-` as `_`), a claude.ai connector by its
 * own name, else the name split at its first `__`. Null for a tool that is not an MCP tool.
 */
export function toolOf(
  name: string,
  servers: readonly string[]
): { server: string; tool: string } | null {
  if (!name.startsWith('mcp__')) return null;
  const rest = name.slice('mcp__'.length);
  const known = [...servers]
    .map((s) => ({ s, as: s.replace(/[^A-Za-z0-9_-]/g, '_') }))
    .sort((a, b) => b.as.length - a.as.length)
    .find(({ as }) => rest.startsWith(`${as}__`));
  if (known) return { server: known.s, tool: rest.slice(known.as.length + 2) };
  const cut = rest.indexOf('__');
  if (cut <= 0) return null;
  const server = rest.slice(0, cut);
  const connector = /^claude_ai_(.+)$/.exec(server);
  return {
    server: connector ? `${connector[1].replace(/_/g, ' ')} (claude.ai)` : server,
    tool: rest.slice(cut + 2)
  };
}

/** A tool's input as the card shows it: each field's value as text, the whole cut at a size. */
export function fieldsOf(input: Record<string, unknown>): {
  fields: PermitField[];
  cut: boolean;
} {
  let left = SHOWN_CHARS;
  let cut = false;
  const fields: PermitField[] = [];
  for (const [name, v] of Object.entries(input)) {
    const whole = typeof v === 'string' ? v : (JSON.stringify(v, null, 2) ?? String(v));
    if (left <= 0) {
      cut = true;
      break;
    }
    const value = whole.length > left ? whole.slice(0, left) : whole;
    if (value.length < whole.length) cut = true;
    left -= value.length;
    fields.push({ name, value });
  }
  return { fields, cut };
}

/**
 * What Claude Code is told for one tool call: allowed at once when this chat already allowed the
 * tool, otherwise a card for the user and their answer. Uuli's own read tools are allowed by flag
 * and never reach here; any tool that is not an MCP tool is refused.
 */
export async function decide(
  call: PermitCall,
  name: string,
  input: Record<string, unknown>,
  signal?: AbortSignal,
  connection?: ConnectionPermission
): Promise<PermitDecision> {
  return resume(call.diagnostics, () =>
    span(async () => {
      const start = performance.now();
      const decision = await permission(
        call,
        name,
        input,
        signal,
        call.once && call.chat ? connection : undefined
      );
      record('mcp.permit', {
        reason: decision.behavior,
        ms: Math.round(performance.now() - start)
      });
      return decision;
    })
  );
}

async function permission(
  call: PermitCall,
  name: string,
  input: Record<string, unknown>,
  signal?: AbortSignal,
  connection?: ConnectionPermission
): Promise<PermitDecision> {
  const allow = (): PermitDecision => ({ behavior: 'allow', updatedInput: input });
  const deny = (message: string): PermitDecision => ({ behavior: 'deny', message });
  const parts = toolOf(name, call.servers);
  if (!parts || parts.server === PERMIT_SERVER) return deny(NOT_THEIRS);
  if (call.closed) return deny(NO_ANSWER);
  const targets = targetsOf(input);
  const yes = state.allowed.get(call.scope)?.get(name);
  // A yes holds while no one else's words entered after it and the call reaches no new target.
  if (!call.once && yes && yes.at === othersCount(call.scope) && within(targets, yes.targets))
    return ran(call.scope, name, allow());
  const { fields, cut } = fieldsOf(input);
  if (cut && call.once) return deny('The request was too large to review. Nothing was sent.');
  if (connection && (await connection.allowed())) {
    if (call.closed || signal?.aborted) return deny(NO_ANSWER);
    othersEntered(call.scope);
    return allow();
  }
  const id = randomBytes(12).toString('base64url');
  const view: PermitAsk = {
    id,
    code: randomBytes(18).toString('base64url'),
    chat: call.chat,
    ...(call.once ? { once: true as const } : {}),
    ...(connection ? { connection: connection.display } : {}),
    where: call.where,
    server: parts.server,
    tool: parts.tool,
    fields,
    ...(cut ? { cut: true } : {}),
    until: Date.now() + PERMIT_WAIT_MS
  };
  const answer = await waitForAnswer(view, call, name, targets, signal, connection);
  if (answer.allow && call.once) {
    othersEntered(call.scope);
    return allow();
  }
  return answer.allow ? ran(call.scope, name, allow()) : deny(answer.why ?? NOT_ALLOWED);
}

// Always ask for exactly this local operation, even with a saved connector approval.
export async function askLocal(
  call: PermitCall,
  local: NonNullable<PermitAsk['local']>,
  input: Record<string, string>,
  signal: AbortSignal,
  saveLocal?: SavePermission,
  credential?: (selection: unknown) => boolean
) {
  if (!call.chat || !call.once || call.closed || signal.aborted) return false;
  const { fields, cut } = fieldsOf(input);
  if (cut) return false;
  const view: PermitAsk = {
    id: randomBytes(12).toString('base64url'),
    code: randomBytes(18).toString('base64url'),
    chat: call.chat,
    where: call.where,
    server: 'Uuli',
    tool: 'local',
    local,
    fields,
    once: true,
    until: Date.now() + permitWait(local)
  };
  const answer = await waitForAnswer(
    view,
    call,
    'local',
    new Set(),
    signal,
    undefined,
    local.skills || local.navigation || local.pages || local.command ? saveLocal : undefined,
    undefined,
    credential
  );
  if (answer.why === NO_ANSWER) return null;
  if (answer.allow) othersEntered(call.scope);
  return answer.allow;
}

// A saved tool permission never grants access to an attachment.
export async function askUpload(
  call: PermitCall,
  upload: NonNullable<PermitAsk['upload']>,
  signal: AbortSignal,
  saveLocal?: SavePermission
) {
  if (!call.chat || !call.once || call.closed || signal.aborted) return false;
  const view: PermitAsk = {
    id: randomBytes(12).toString('base64url'),
    code: randomBytes(18).toString('base64url'),
    chat: call.chat,
    where: call.where,
    server: 'Linear',
    tool: 'upload',
    fields: [],
    upload,
    once: true,
    until: Date.now() + PERMIT_WAIT_MS
  };
  const answer = await waitForAnswer(view, call, 'upload', new Set(), signal, undefined, saveLocal);
  if (answer.allow) othersEntered(call.scope);
  return answer.allow;
}

// Setup cards carry no tool approval. Only the server can choose the next setting.
export async function askChatSetup(chat: string, setup: ChatSetup, signal: AbortSignal) {
  const call = openPermitCall({ scope: 'chat:' + chat, chat, where: 'A chat' }, [], true);
  try {
    const view: PermitAsk = {
      id: randomBytes(12).toString('base64url'),
      code: randomBytes(18).toString('base64url'),
      chat,
      where: call.where,
      server: setup.provider,
      tool: '',
      fields: [],
      setup,
      once: true,
      until: Date.now() + PERMIT_WAIT_MS
    };
    return await waitForAnswer(view, call, '', new Set(), signal);
  } finally {
    closePermitCall(call);
  }
}

export async function askLaunch(
  chat: string,
  launch: NonNullable<PermitAsk['launch']>,
  signal: AbortSignal
) {
  return askOnce(chat, { tool: 'open_application', launch }, signal);
}

export function askChats(
  chat: string,
  chats: NonNullable<PermitAsk['chats']>,
  signal: AbortSignal
) {
  return askOnce(chat, { tool: 'start_chats', chats }, signal);
}

async function askOnce(
  chat: string,
  request: Pick<PermitAsk, 'tool' | 'launch' | 'chats'>,
  signal: AbortSignal
) {
  const call = openPermitCall({ scope: 'chat:' + chat, chat, where: 'A chat' }, [], true);
  try {
    return await waitForAnswer(
      {
        id: randomBytes(12).toString('base64url'),
        code: randomBytes(18).toString('base64url'),
        chat,
        where: call.where,
        server: 'Uuli',
        ...request,
        fields: [],
        once: true,
        until: Date.now() + PERMIT_WAIT_MS
      },
      call,
      '',
      new Set(),
      signal
    );
  } finally {
    closePermitCall(call);
  }
}

export async function askQuestions(
  call: PermitCall,
  provider: string,
  questions: NonNullable<PermitAsk['questions']>,
  signal: AbortSignal
): Promise<string[][] | null> {
  if (!call.chat || !call.once || !call.cancelQuestion || call.closed || signal.aborted)
    return null;
  const view: PermitAsk = {
    id: randomBytes(12).toString('base64url'),
    code: randomBytes(18).toString('base64url'),
    chat: call.chat,
    where: call.where,
    server: provider,
    tool: 'question',
    questions,
    fields: [],
    once: true,
    until: Date.now() + PERMIT_WAIT_MS
  };
  let replies: string[][] | null = null;
  const answer = await waitForAnswer(
    view,
    call,
    'question',
    new Set(),
    signal,
    undefined,
    undefined,
    (values) => {
      replies = values;
    }
  );
  if (!answer.allow && !signal.aborted && !call.closed) call.cancelQuestion();
  return answer.allow ? replies : null;
}

function waitForAnswer(
  view: PermitAsk,
  call: PermitCall,
  name: string,
  targets: Set<string>,
  signal?: AbortSignal,
  connection?: ConnectionPermission,
  saveLocal?: SavePermission,
  reply?: (answers: string[][]) => void,
  credential?: (selection: unknown) => boolean
) {
  const { id } = view;
  return new Promise<{ allow: boolean; why?: string; launchScope?: 'chat' | 'always' }>(
    (resolve) => {
      const audit = view.questions ? null : permitAudit(view);
      let done = false;
      const settle = (
        yes: boolean,
        why?: string,
        launchScope?: 'chat' | 'always',
        saved?: 'chat' | 'always'
      ) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', gone);
        state.pending.delete(id);
        tell();
        if (!audit) return resolve({ allow: yes, why });
        const decision = yes
          ? 'allowed'
          : why === NO_ANSWER
            ? Date.now() >= view.until
              ? 'expired'
              : 'cancelled'
            : 'declined';
        void audit(decision, saved ?? launchScope).then((recorded) => {
          if (
            !recorded &&
            yes &&
            (view.local?.setting ||
              view.local?.install ||
              view.local?.commands ||
              view.local?.credential ||
              view.local?.preview ||
              view.local?.nativeCli ||
              view.local?.nativeWork ||
              view.local?.nativeCommand ||
              view.local?.macCommand ||
              view.local?.pullRequest)
          )
            return resolve({ allow: false, why: NO_ANSWER });
          resolve({ allow: yes, why, ...(launchScope ? { launchScope } : {}) });
        });
      };
      const expire = () => settle(false, NO_ANSWER);
      // Keep the original unexecuted connector call alive for one review window.
      // Rotate the card code both on expiry and renewal so stale approvals fail.
      let timer = setTimeout(() => {
        const pending = state.pending.get(id);
        if (
          !pending ||
          pending.saving ||
          !call.developer ||
          !call.once ||
          !connection ||
          call.closed ||
          signal?.aborted ||
          Date.now() >= view.until + PERMIT_WAIT_MS
        )
          return expire();
        view.renewable = true;
        view.code = randomBytes(18).toString('base64url');
        view.until += PERMIT_WAIT_MS;
        timer = setTimeout(expire, Math.max(0, view.until - Date.now()));
        pending.renew = () => {
          if (done || call.closed || signal?.aborted || Date.now() >= view.until || !view.renewable)
            return false;
          clearTimeout(timer);
          delete view.renewable;
          delete pending.renew;
          view.code = randomBytes(18).toString('base64url');
          view.until = Date.now() + PERMIT_WAIT_MS;
          timer = setTimeout(expire, PERMIT_WAIT_MS);
          tell();
          return true;
        };
        tell();
      }, permitWait(view.local));
      const gone = () => settle(false, NO_ANSWER);
      signal?.addEventListener('abort', gone, { once: true });
      state.pending.set(id, {
        view,
        call,
        name,
        targets,
        settle,
        connection,
        saveLocal,
        reply,
        credential
      });
      tell();
      if (signal?.aborted) gone();
    }
  );
}

/**
 * A tool of theirs runs: what it gives back is unknown to Uuli, so it counts as someone else's
 * words entering the scope. Every other tool's yes there lapses, and the chat's changes wait on a
 * card (`live/taint.ts`). The tool's own yes keeps step, since it was allowed to read that.
 */
function ran(scope: string, name: string, d: PermitDecision): PermitDecision {
  const n = othersEntered(scope);
  const yes = state.allowed.get(scope)?.get(name);
  if (yes) yes.at = n;
  return d;
}

export function renewPermit(id: string, code: string) {
  const pending = state.pending.get(id);
  return !!(pending?.renew && sameCode(pending.view.code, code) && pending.renew());
}

/**
 * The user's answer to one card, checked against the card's own code. Allow keeps the tool
 * allowed in the chat (or the one Make or Change) for the targets its card showed, until someone
 * else's words enter after it, and lets the same tool's other cards there with no new target run
 * too. False when no such card is waiting or the code is wrong.
 */
export function answerPermit(
  id: string,
  code: string,
  allow: boolean,
  launchScope?: 'chat' | 'always',
  launchIndex?: number,
  selection?: unknown
): boolean {
  const p = state.pending.get(id);
  if (!p || p.saving || typeof code !== 'string' || !sameCode(p.view.code, code)) return false;
  // The timer may still be queued when the Mac wakes from sleep.
  if (p.call.closed || Date.now() >= p.view.until) {
    p.settle(false, NO_ANSWER);
    return false;
  }
  if (p.view.renewable && allow) return false;
  if (launchScope && (!allow || !p.view.launch)) return false;
  if (allow && p.view.launch) {
    const index = launchIndex ?? (p.view.launch.choices.length === 1 ? 0 : -1);
    if (!Number.isSafeInteger(index) || index < 0 || index >= p.view.launch.choices.length)
      return false;
    p.view.launch.selected = index;
  } else if (launchIndex !== undefined) return false;

  if (p.view.questions) {
    if (!p.reply) return false;
    if (allow) {
      if (!validReplies(p.view.questions, selection, p.call.developer)) return false;
      p.reply(selection);
    } else if (selection !== undefined) return false;
    p.settle(allow);
    return true;
  }
  if (allow && p.view.local?.nativeCommand && p.view.local.repeat) {
    if (selection !== undefined && selection !== 'session' && selection !== 'prefix') return false;
    if (selection === 'prefix' && !p.view.local.repeat.prefix) return false;
    p.view.local.repeat.selected = selection;
  } else if (
    allow &&
    (p.view.local?.nativeWork || p.view.local?.nativeCli) &&
    p.view.local.developer
  ) {
    if (selection !== undefined && selection !== 'always') return false;
    p.view.local.developer.selected = selection === 'always';
  } else if (allow && p.view.local?.setupPreview && p.view.local.preview === 'dev-server') {
    if (selection !== undefined && selection !== 'save') return false;
    p.view.local.setupPreview.save = selection === 'save';
  } else if (
    allow &&
    p.view.local?.privatePreview &&
    (p.view.local.connectionWrite ||
      p.view.local.preview === 'dev-server' ||
      p.view.local.preview === 'inspect-preview')
  ) {
    if (selection !== undefined && selection !== 'session' && selection !== 'always') return false;
    if (selection === 'always' && p.view.local.privatePreview.revisionOnly) return false;
    p.view.local.privatePreview.selected = selection;
  } else if (allow && p.view.local?.credential) {
    if (!p.credential?.(selection)) return false;
  } else if (allow && p.view.local?.pullRequest) {
    if (!isPullStep(selection)) return false;
    p.view.local.pullRequest.selected = selection;
  } else if (allow && p.view.chats) {
    if (!selection || typeof selection !== 'object') return false;
    const {
      chains,
      selected,
      worktrees,
      commands,
      autoSave,
      developer,
      briefs,
      specialists,
      overrides,
      gates,
      modes
    } = selection as Partial<NonNullable<NonNullable<PermitAsk['chats']>['choice']>>;
    const n = p.view.chats.tasks.length;
    if (
      !Array.isArray(selected) ||
      !selected.length ||
      selected.length > n ||
      new Set(selected).size !== selected.length ||
      selected.some((index) => !Number.isSafeInteger(index) || index < 0 || index >= n) ||
      typeof worktrees !== 'boolean' ||
      typeof commands !== 'boolean' ||
      typeof autoSave !== 'boolean' ||
      (developer !== undefined && typeof developer !== 'boolean') ||
      (developer && (!p.view.chats.developer || worktrees)) ||
      (worktrees && !p.view.chats.base) ||
      (!worktrees && (commands || autoSave))
    )
      return false;
    if (
      briefs !== undefined &&
      (!Array.isArray(briefs) ||
        briefs.length !== n ||
        briefs.some((v) => typeof v !== 'string' || !v.trim() || v.length > 16000))
    )
      return false;
    if (
      specialists !== undefined &&
      (!Array.isArray(specialists) ||
        specialists.length !== n ||
        specialists.some(
          (id) =>
            typeof id !== 'string' ||
            (id && !p.view.chats?.specialists?.some((a: { id: string }) => a.id === id))
        ))
    )
      return false;
    if (
      overrides !== undefined &&
      (!Array.isArray(overrides) ||
        overrides.length !== n ||
        overrides.some(
          (id, i) =>
            typeof id !== 'string' ||
            (id &&
              (!p.view.chats?.specialists?.some(
                (a: { id: string; profile?: boolean }) => a.profile && a.id === id
              ) ||
                !p.view.chats?.specialists?.some(
                  (a: { id: string; profile?: boolean }) => !a.profile && a.id === specialists?.[i]
                )))
        ))
    )
      return false;
    if (
      gates !== undefined &&
      (!Array.isArray(gates) ||
        gates.length !== n ||
        gates.some((g) => g !== 'pause' && g !== 'auto'))
    )
      return false;
    if (
      modes !== undefined &&
      (!Array.isArray(modes) ||
        modes.length !== n ||
        modes.some(
          (m, i) =>
            !['plan', 'ask', 'auto', 'edits', 'approve'].includes(m) ||
            (!developer && !['ask', 'plan'].includes(m)) ||
            (!specialists?.[i] && m !== 'ask')
        ))
    )
      return false;
    const batch: NonNullable<PermitAsk['chats']> = p.view.chats;
    const hasChains = batch.tasks.some((t) => t.chain);
    const steps = hasChains ? reviewedChains(batch, chains, !!developer) : undefined;
    if (
      hasChains &&
      (!steps ||
        (!worktrees && !developer) ||
        (developer && batch.developer !== 'isolated') ||
        commands ||
        autoSave)
    )
      return false;
    if (!hasChains && chains !== undefined) return false;
    p.view.chats.choice = {
      ...(steps ? { chains: steps } : {}),
      ...(modes ? { modes: [...modes] } : {}),
      ...(gates ? { gates: [...gates] } : {}),
      ...(briefs ? { briefs: [...briefs] } : {}),
      ...(specialists ? { specialists: [...specialists] } : {}),
      ...(overrides ? { overrides: [...overrides] } : {}),
      selected: [...selected],
      worktrees,
      commands,
      autoSave,
      ...(developer ? { developer } : {})
    };
  } else if (selection !== undefined) return false;
  if (allow && !p.call.once) {
    keepAllowed(p.call.scope, p.name, p.targets);
    for (const other of [...state.pending.values()])
      if (
        other !== p &&
        !other.call.once &&
        !other.call.closed &&
        Date.now() < other.view.until &&
        other.call.scope === p.call.scope &&
        other.name === p.name &&
        within(other.targets, p.targets)
      )
        other.settle(true);
  }
  if (p.view.upload) {
    const { marker, issue } = p.view.upload;
    p.call.decision?.(
      allow
        ? 'You allowed one upload of ' + marker + ' to Linear for ' + issue + '.'
        : 'You declined the upload of ' + marker + ' to Linear.'
    );
  } else if (!p.view.setup && !p.view.local && !p.view.chats) {
    const service =
      p.view.connection?.label ??
      (/^[a-zA-Z0-9_.-]{1,60}$/.test(p.view.server) ? p.view.server : 'the connected service');
    const action = /^[a-zA-Z0-9_-]{1,80}$/.test(p.view.tool)
      ? p.view.tool.replaceAll('_', ' ')
      : 'request';
    p.call.decision?.(
      allow
        ? `You allowed “${action}” on ${service} ${p.call.once ? 'once' : 'in this chat'}.`
        : `You declined “${action}” on ${service}.`
    );
  }
  p.settle(allow, allow ? undefined : NOT_ALLOWED, launchScope);
  return true;
}

// Resolve only the matching requests in this turn. Other open chats keep their own decisions.
export async function rememberPermit(id: string, code: string, chatOnly = false): Promise<boolean> {
  const p = state.pending.get(id);
  if (
    !p ||
    p.saving ||
    p.view.renewable ||
    p.view.local?.credential ||
    p.view.questions ||
    !sameCode(p.view.code, code) ||
    (chatOnly && !p.view.local?.navigation && !p.view.local?.pages)
  )
    return false;
  const current = () => state.pending.get(id) === p && !p.call.closed && Date.now() < p.view.until;
  if (!current()) return false;
  p.saving = true;
  try {
    if (p.saveLocal) {
      if (!(await p.saveLocal(current, chatOnly)) || !current()) {
        p.settle(false, NO_ANSWER);
        return false;
      }
      if (p.view.local?.pages) {
        for (const other of [...state.pending.values()]) {
          if (other.call === p.call && other.view.local?.pages && Date.now() < other.view.until)
            other.settle(true, undefined, undefined, chatOnly ? 'chat' : 'always');
        }
      } else p.settle(true, undefined, undefined, chatOnly ? 'chat' : 'always');
      return true;
    }
    if (!p.connection || !(await p.connection.save(current)) || !current()) return false;
    p.call.decision?.(
      `You chose to always allow all ${p.connection.display.label} tools for this ${p.connection.display.provider} profile.`
    );
    for (const other of [...state.pending.values()]) {
      if (
        other.call === p.call &&
        !other.view.renewable &&
        other.connection?.id === p.connection.id &&
        Date.now() < other.view.until
      )
        other.settle(true, undefined, undefined, chatOnly ? 'chat' : 'always');
    }
    return true;
  } finally {
    p.saving = false;
  }
}

function sameCode(a: string, b: string): boolean {
  const sha = (t: string) => createHash('sha256').update(t).digest();
  return timingSafeEqual(sha(a), sha(b));
}

function keepAllowed(scope: string, name: string, targets: Set<string>): void {
  const set = state.allowed.get(scope) ?? new Map<string, Allowed>();
  set.set(name, { at: othersCount(scope), targets: new Set(targets) });
  // Kept newest last, so the oldest chat is forgotten first.
  state.allowed.delete(scope);
  state.allowed.set(scope, set);
  while (state.allowed.size > KEPT_SCOPES) {
    const oldest = state.allowed.keys().next().value;
    if (oldest === undefined) break;
    state.allowed.delete(oldest);
  }
}

/** The tools a chat allowed, forgotten (a chat deleted). */
export function forgetPermits(scope: string): void {
  state.allowed.delete(scope);
}

/** Every card waiting now, oldest first. */
export function permitAsks(): PermitAsk[] {
  return [...state.pending.values()].map((p) => p.view);
}

/** Hears the waiting cards each time they change, and at once. Returns the way to stop. */
export function watchPermits(fn: (asks: PermitAsk[]) => void): () => void {
  state.watchers.add(fn);
  fn(permitAsks());
  return () => state.watchers.delete(fn);
}

function tell(): void {
  const asks = permitAsks();
  for (const fn of state.watchers) {
    try {
      fn(asks);
    } catch (e) {
      console.error('uuli: a watcher of tool asks failed', e);
    }
  }
}
