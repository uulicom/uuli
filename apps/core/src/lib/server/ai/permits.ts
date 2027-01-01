import { holdVisualApproval, visualApproval } from '../image-review.ts';
import { approvalRequest, awaitingApproval } from './approval-wait.ts';
import { toolSignal } from './debug-log.ts';
import { workers } from '../workflows/active.ts';
import { pauseForDecision } from '../decision-time.ts';
import { isPullStep } from '../../chats/pull-status.ts';
import { QUESTION_WITHDRAWN, validReplies } from './questions.ts';
import { permitAudit } from '../approval-history.ts';
import { scope as diagnosticScope, resume, span, record } from '../diagnostics.ts';
// Your AI's tools ask you first: a tool from the user's own MCP servers runs only after they allow
// it. A yes holds for that tool in that chat until someone else's words enter the chat after it,
// or a call names a target the yes did not show (a recipient, an address, a path). Claude Code
// asks Uuli through `--permission-prompt-tool` (the `uuli-ask` server, `permit-server.ts`); Uuli
// shows a card where the call came from and waits for the answer. A live request waits until answered or cancelled.
// docs/decisions/2026-12-10_your-ais-tools-ask-you-first.md
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { type ChatSetup, type PermitAsk, type PermitField } from '#lib/permits/types.ts';
import { PERMIT_SERVER } from '../agent-tools.ts';
import { othersCount, othersEntered } from '../live/taint.ts';
import { localUrl } from '../live/turn.ts';

/** The most characters of a tool's input a card carries; the rest is cut and said so. */
const SHOWN_CHARS = 100_000;

/** The most chats whose allowed tools are kept; the oldest is forgotten first. */
const KEPT_SCOPES = 500;

/** Who the card is for and where it shows. */
export interface PermitScope {
  profileLabel?: string;
  sessionId?: string;
  cancelQuestion?: () => void;
  /** The original chat turn was explicitly stopped, restarted or deleted. */
  stop?: AbortSignal;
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
/** Said to the AI when the call ended without an answer. */
export const NO_ANSWER =
  'The request ended without an answer, so the tool did not run. Do not try it again in this answer; tell them what you would have done.';
/** Said to the AI for a tool that is not one of the user's own. */
export const NOT_THEIRS = "Only the user's own connected tools may run here.";

export interface ConnectionPermission {
  id: string;
  display: NonNullable<PermitAsk['connection']>;
  allowed: () => Promise<boolean>;
  save: (stillPending: () => boolean) => Promise<boolean>;
}

export type SavePermission = ((pending: () => boolean, chatOnly: boolean) => Promise<boolean>) & {
  navigationKey?: string;
};

interface Pending {
  credential?: (selection: unknown) => boolean;
  reply?: (answers: string[][]) => void;
  connection?: ConnectionPermission;
  saveLocal?: SavePermission;
  saving?: boolean;
  approvalSignal?: AbortSignal;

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
  handoffs: new Map(),
  inputs: new Map(),
  recovered: new Map(),
  allowed: new Map(),
  watchers: new Set()
});

interface PermitState {
  calls: Map<string, PermitCall>;
  pending: Map<string, Pending>;
  handoffs: Map<string, PermitAsk>;
  inputs: Map<string, PermitAsk>;
  recovered: Map<string, PermitAsk>;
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
export function closeChatPermits(chat: string, run?: string) {
  for (const call of state.calls.values()) if (call.chat === chat) closePermitCall(call);
  if (run) return;
  forgetPermits('chat:' + chat);
  removeRecoveredQuestions(chat);
  for (const ask of state.inputs.values())
    if (
      ask.chat === chat ||
      ask.local?.workflowInput?.parent === chat ||
      ask.local?.fileReview?.parent === chat
    )
      syncWorkflowInputs([], (ask.local!.workflowInput ?? ask.local!.fileReview)!.runId);
  for (const ask of state.handoffs.values()) if (ask.chat === chat) removeHandoff(ask.id);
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
  connection?: ConnectionPermission,
  automatic = false
): Promise<PermitDecision> {
  return resume(call.diagnostics, () =>
    span(async () => {
      const start = performance.now();
      const decision = await permission(
        call,
        name,
        input,
        signal,
        call.once && call.chat ? connection : undefined,
        !!(automatic && call.once && call.chat)
      );
      record('mcp.permit', {
        kind: connection || toolOf(name, call.servers) ? 'connector' : 'other',
        reason:
          decision.behavior === 'deny' &&
          decision.message === NO_ANSWER &&
          signal?.reason?.name === 'TimeoutError'
            ? 'expired'
            : decision.behavior,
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
  connection?: ConnectionPermission,
  automatic = false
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
  if (automatic || (connection && (await connection.allowed()))) {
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
    created: Date.now()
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
  const activeSignal = toolSignal(signal);
  if (!call.chat || !call.once || call.closed || activeSignal.aborted) return false;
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
    created: Date.now()
  };
  const started = performance.now();
  const answer = await waitForAnswer(
    view,
    call,
    'local',
    new Set(),
    activeSignal,
    undefined,
    local.skills || local.navigation || local.pages || local.command ? saveLocal : undefined,
    undefined,
    credential
  );
  record('mcp.permit', {
    kind: local.install
      ? 'install'
      : local.control
        ? 'computer'
        : local.command || local.nativeCommand || local.macCommand || local.commands
          ? 'command'
          : local.connectionWrite
            ? 'connector'
            : local.downloads || local.commit
              ? 'file'
              : 'other',
    reason: answer.allow
      ? 'allow'
      : answer.why === NO_ANSWER && activeSignal.reason?.name === 'TimeoutError'
        ? 'expired'
        : 'deny',
    ms: Math.round(performance.now() - started)
  });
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
  const activeSignal = toolSignal(signal);
  if (!call.chat || !call.once || call.closed || activeSignal.aborted) return false;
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
    created: Date.now()
  };
  const answer = await waitForAnswer(
    view,
    call,
    'upload',
    new Set(),
    activeSignal,
    undefined,
    saveLocal
  );
  if (answer.allow) othersEntered(call.scope);
  return answer.allow;
}

// Setup cards carry no tool approval. Only the server can choose the next setting.
export async function askChatSetup(
  chat: string,
  setup: ChatSetup,
  signal: AbortSignal,
  profileLabel?: string
) {
  const call = openPermitCall(
    { profileLabel, scope: 'chat:' + chat, chat, where: 'A chat' },
    [],
    true
  );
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
      created: Date.now()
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

async function askOnce(
  chat: string,
  request: Pick<PermitAsk, 'tool' | 'launch'>,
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
        created: Date.now()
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
  signal: AbortSignal,
  onRestored?: () => void
): Promise<string[][] | null> {
  if (!call.chat || !call.once || !call.cancelQuestion || call.closed || signal.aborted)
    return null;
  const questionText = JSON.stringify(questions);
  if (visualApproval(questionText)) {
    if (await holdVisualApproval(call.chat, questionText)) return null;
    if (call.closed || signal.aborted) return null;
  }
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
    created: Date.now()
  };
  if ([...state.recovered.values()].some((card) => card.chat === call.chat))
    await (await import('./recovery.ts')).forgetQuestions(call.chat, true);
  // Commit before publishing the live card. A crash from here on can restore
  // only the question, never its provider token or the authority to run a tool.
  const saved = call.line
    ? await (
        await import('./recovery.ts')
      ).saveQuestion(call.line, call.chat, provider, questions, call.stop)
    : undefined;
  const finish = async (settled: boolean) => {
    if (await saved?.(settled)) onRestored?.();
  };
  if (call.closed || signal.aborted || call.stop?.aborted) {
    await finish(!!call.stop?.aborted || signal.reason === QUESTION_WITHDRAWN);
    return null;
  }
  let replies: string[][] | null = null;
  const answer = await waitForAnswer(
    view,
    call,
    'question',
    new Set(),
    call.stop ? AbortSignal.any([signal, call.stop]) : signal,
    undefined,
    undefined,
    (values) => {
      replies = values;
    }
  );
  await finish(
    answer.why !== NO_ANSWER || !!call.stop?.aborted || signal.reason === QUESTION_WITHDRAWN
  );
  if (!answer.allow && answer.why !== NO_ANSWER && !signal.aborted && !call.closed)
    call.cancelQuestion();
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
  if (call.profileLabel) view.profileLabel = call.profileLabel;
  const request = approvalRequest.getStore();
  const preview = view.local?.preview;
  let approvalSignal: AbortSignal | undefined;
  if (
    (request?.tool === 'dev_server' &&
      (preview === 'dev-server' ||
        preview === 'open-preview' ||
        preview === 'close-preview' ||
        preview === 'inspect-preview')) ||
    (request?.tool === 'pull_request' && (view.local?.pullRequest || preview === 'update-pr'))
  ) {
    approvalSignal = request.signal;
    awaitingApproval.set(approvalSignal, request.tool);
    signal = signal ? AbortSignal.any([signal, approvalSignal]) : approvalSignal;
  }
  signal = toolSignal(signal);
  const { id } = view;
  return new Promise<{ allow: boolean; why?: string; launchScope?: 'chat' | 'always' }>(
    (resolve) => {
      const resumeBudget = pauseForDecision(call.chat ?? call.scope);
      const worker = call.chat ? workers.get(call.chat) : undefined;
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
        if (approvalSignal) awaitingApproval.delete(approvalSignal);
        // A provider can close while its tool is still asking. The live card
        // expires, but the workflow must not interpret that as permission.
        if (worker && why === NO_ANSWER && signal?.reason !== QUESTION_WITHDRAWN)
          worker.unanswered = true;
        resumeBudget();
        signal?.removeEventListener('abort', gone);
        state.pending.delete(id);
        tell();
        if (!audit) return resolve({ allow: yes, why });
        const decision = yes ? 'allowed' : why === NO_ANSWER ? 'cancelled' : 'declined';
        void audit(decision, saved ?? launchScope).then((recorded) => {
          if (
            !recorded &&
            yes &&
            (view.local?.orchestration ||
              view.local?.setting ||
              view.local?.install ||
              view.local?.commands ||
              view.local?.credential ||
              view.local?.preview ||
              view.local?.nativeCli ||
              view.local?.nativeWork ||
              view.local?.nativeCommand ||
              view.local?.macCommand ||
              view.local?.repository ||
              view.local?.pullRequest)
          )
            return resolve({ allow: false, why: NO_ANSWER });
          resolve({ allow: yes, why, ...(launchScope ? { launchScope } : {}) });
        });
      };
      const gone = () => settle(false, NO_ANSWER);
      signal?.addEventListener('abort', gone, { once: true });
      state.pending.set(id, {
        view,
        call,
        name,
        targets,
        settle,
        approvalSignal,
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
  if (p.call.closed) {
    p.settle(false, NO_ANSWER);
    return false;
  }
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
  } else if (selection !== undefined) return false;
  if (allow && !p.call.once) {
    keepAllowed(p.call.scope, p.name, p.targets);
    for (const other of [...state.pending.values()])
      if (
        other !== p &&
        !other.call.once &&
        !other.call.closed &&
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
    p.view.local?.credential ||
    p.view.questions ||
    !sameCode(p.view.code, code) ||
    (chatOnly && !p.view.local?.navigation && !p.view.local?.pages)
  )
    return false;
  const current = () => state.pending.get(id) === p && !p.call.closed;
  if (!current()) return false;
  p.saving = true;
  if (p.approvalSignal) awaitingApproval.delete(p.approvalSignal);
  try {
    if (p.saveLocal) {
      if (!(await p.saveLocal(current, chatOnly)) || !current()) {
        p.settle(false, NO_ANSWER);
        return false;
      }
      const navigation = p.view.local?.navigation && p.saveLocal.navigationKey;
      if (p.view.local?.pages || navigation) {
        for (const other of [...state.pending.values()]) {
          if (
            other.call === p.call &&
            ((p.view.local?.pages && other.view.local?.pages) ||
              (navigation &&
                other.view.local?.navigation &&
                other.saveLocal?.navigationKey === navigation))
          )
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
      if (other.call === p.call && other.connection?.id === p.connection.id)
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

// Launch cards outlive the provider call. Only the public review and a fresh
// per-process response code enter the permit stream (including the HUD).
export function showHandoff(
  id: string,
  chat: string,
  chats: NonNullable<PermitAsk['chats']>,
  created = Date.now()
) {
  if (state.handoffs.has(id)) return;
  state.handoffs.set(id, {
    id,
    chat,
    chats,
    code: randomBytes(18).toString('base64url'),
    where: 'A chat',
    server: 'Uuli',
    tool: 'handoff_work',
    fields: [],
    once: true,
    created
  });
  tell();
}
export function removeHandoff(id: string) {
  if (state.handoffs.delete(id)) tell();
}
export function handoffCard(id: string, code: string) {
  const view = state.handoffs.get(id);
  return view && sameCode(view.code, code) ? view : undefined;
}

// The task receipt is durable. A code is good only for this version of this pause, in this
// process. A second SSE subscriber must not invalidate the first window's open card.
export function syncWorkflowInputs(views: Omit<PermitAsk, 'code'>[], run?: string) {
  const next = new Set(views.map((view) => view.id));
  let changed = false;
  for (const [id, ask] of state.inputs) {
    if (
      (!run || (ask.local?.workflowInput ?? ask.local?.fileReview)?.runId === run) &&
      !next.has(id)
    ) {
      state.inputs.delete(id);
      changed = true;
    }
  }
  for (const view of views) {
    if (
      state.inputs.has(view.id) &&
      state.inputs.get(view.id)?.local?.fileReview?.code === view.local?.fileReview?.code
    )
      continue;
    state.inputs.set(view.id, { ...view, code: randomBytes(18).toString('base64url') });
    changed = true;
  }
  if (changed) tell();
}

export function workflowInputCard(id: string, code: string) {
  const view = state.inputs.get(id);
  return view && sameCode(view.code, code) ? view : undefined;
}

// Include only live decisions, never a recovered question or a saved proposal.
export function restartDecisions() {
  return Array.from(state.pending, ([id, p]) => ({
    chat: p.view.chat,
    instance: p,
    stop: p.saving
      ? undefined
      : () => {
          if (state.pending.get(id) !== p || p.saving) return false;
          p.settle(false, NO_ANSWER);
          return true;
        }
  }));
}

/** A detached Dev window can return to its caller. Saved proposals are safe to reload. */
export function liveDecisionsPending() {
  return state.pending.size > 0;
}

// Deliberately separate from pending. No live answer or permission route can
// find a restored card, even with the correct code.
export function showRecoveredQuestion(
  id: string,
  chat: string,
  server: string,
  questions: NonNullable<PermitAsk['questions']>,
  created: number
) {
  if (state.recovered.has(id)) return;
  state.recovered.set(id, {
    id,
    chat,
    server,
    questions,
    created,
    recovered: true,
    code: randomBytes(18).toString('base64url'),
    where: 'A chat',
    tool: 'question',
    fields: [],
    once: true
  });
  record('chat.recovery', { outcome: 'restored' });
  tell();
}

export function recoveredCard(id: string, code: string, chat: string) {
  const card = state.recovered.get(id);
  return card && card.chat === chat && typeof code === 'string' && sameCode(card.code, code)
    ? card
    : undefined;
}

export function removeRecoveredQuestions(chat: string, id?: string) {
  const before = state.recovered.size;
  for (const card of state.recovered.values())
    if (card.chat === chat && (!id || card.id === id)) state.recovered.delete(card.id);
  if (state.recovered.size !== before) tell();
}

/** Every card waiting now, oldest first. */
export function permitAsks(): PermitAsk[] {
  return [...state.pending.values()]
    .map((p) => p.view)
    .concat(
      [...state.inputs.values()],
      [...state.handoffs.values()],
      [...state.recovered.values()]
    );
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
