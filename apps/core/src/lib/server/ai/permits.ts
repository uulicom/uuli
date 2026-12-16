import { scope as diagnosticScope, resume, span, record } from '../diagnostics.ts';
// Your AI's tools ask you first: a tool from the user's own MCP servers runs only after they allow
// it. A yes holds for that tool in that chat until someone else's words enter the chat after it,
// or a call names a target the yes did not show (a recipient, an address, a path). Claude Code
// asks Uuli through `--permission-prompt-tool` (the `uuli-ask` server, `permit-server.ts`); Uuli
// shows a card where the call came from and waits for the answer. No answer within
// `PERMIT_WAIT_MS`, or the call ending, is no.
// docs/decisions/2026-12-10_your-ais-tools-ask-you-first.md
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { PermitAsk, PermitField } from '#lib/permits/types.ts';
import { PERMIT_SERVER } from '../agent-tools.ts';
import { othersCount, othersEntered } from '../live/taint.ts';
import { localUrl } from '../live/turn.ts';

/** How long a card waits for the user before it counts as no. */
export const PERMIT_WAIT_MS = 5 * 60_000;

/** The most characters of a tool's input a card carries; the rest is cut and said so. */
const SHOWN_CHARS = 100_000;

/** The most chats whose allowed tools are kept; the oldest is forgotten first. */
const KEPT_SCOPES = 500;

/** Who the card is for and where it shows. */
export interface PermitScope {
  /** What one yes covers: `chat:<id>` for a chat, a new one per call for Make and a Change. */
  scope: string;
  /** The chat it shows in, when the call is a chat's. */
  chat: string | null;
  /** Where the call came from, in the user's words: "A chat", "Make something". */
  where: string;
}

/** One call to the AI that may ask: its token, and the names of the servers it was given. */
export interface PermitCall extends PermitScope {
  diagnostics?: ReturnType<typeof diagnosticScope>;
  readonly token: string;
  /** The login's server names as Claude was given them, for the card's words. */
  readonly servers: readonly string[];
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

interface Pending {
  view: PermitAsk;
  call: PermitCall;
  /** The tool's full name, as Claude gave it. */
  name: string;
  /** What the call reaches (`targetsOf`): a yes covers these and no others. */
  targets: Set<string>;
  settle: (allow: boolean, why?: string) => void;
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
export function openPermitCall(scope: PermitScope, servers: readonly string[]): PermitCall {
  const call: PermitCall = {
    ...scope,
    diagnostics: diagnosticScope(),
    token: randomBytes(32).toString('base64url'),
    servers: [...servers],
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
  signal?: AbortSignal
): Promise<PermitDecision> {
  return resume(call.diagnostics, () =>
    span(async () => {
      const start = performance.now();
      const decision = await permission(call, name, input, signal);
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
  signal?: AbortSignal
): Promise<PermitDecision> {
  const allow = (): PermitDecision => ({ behavior: 'allow', updatedInput: input });
  const deny = (message: string): PermitDecision => ({ behavior: 'deny', message });
  const parts = toolOf(name, call.servers);
  if (!parts || parts.server === PERMIT_SERVER) return deny(NOT_THEIRS);
  if (call.closed) return deny(NO_ANSWER);
  const targets = targetsOf(input);
  const yes = state.allowed.get(call.scope)?.get(name);
  // A yes holds while no one else's words entered after it and the call reaches no new target.
  if (yes && yes.at === othersCount(call.scope) && within(targets, yes.targets))
    return ran(call.scope, name, allow());
  const { fields, cut } = fieldsOf(input);
  const id = randomBytes(12).toString('base64url');
  const view: PermitAsk = {
    id,
    code: randomBytes(18).toString('base64url'),
    chat: call.chat,
    where: call.where,
    server: parts.server,
    tool: parts.tool,
    fields,
    ...(cut ? { cut: true } : {}),
    until: Date.now() + PERMIT_WAIT_MS
  };
  const answer = await new Promise<{ allow: boolean; why?: string }>((resolve) => {
    let done = false;
    const settle = (yes: boolean, why?: string) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', gone);
      state.pending.delete(id);
      tell();
      resolve({ allow: yes, why });
    };
    const timer = setTimeout(() => settle(false, NO_ANSWER), PERMIT_WAIT_MS);
    const gone = () => settle(false, NO_ANSWER);
    signal?.addEventListener('abort', gone, { once: true });
    state.pending.set(id, { view, call, name, targets, settle });
    tell();
    if (signal?.aborted) gone();
  });
  return answer.allow ? ran(call.scope, name, allow()) : deny(answer.why ?? NOT_ALLOWED);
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
export function answerPermit(id: string, code: string, allow: boolean): boolean {
  const p = state.pending.get(id);
  if (!p || typeof code !== 'string' || !sameCode(p.view.code, code)) return false;
  if (allow) {
    keepAllowed(p.call.scope, p.name, p.targets);
    for (const other of [...state.pending.values()])
      if (
        other !== p &&
        other.call.scope === p.call.scope &&
        other.name === p.name &&
        within(other.targets, p.targets)
      )
        other.settle(true);
  }
  p.settle(allow, allow ? undefined : NOT_ALLOWED);
  return true;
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
