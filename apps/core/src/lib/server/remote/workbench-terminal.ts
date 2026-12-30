import { randomUUID } from 'node:crypto';
import type { Result, TerminalAction, TerminalSnapshot } from '@uuli/remote-protocol';
import { z } from 'zod';
import { launchActions, terminalStarts, terminalPermissions } from './terminal-start.ts';
import { record } from '../diagnostics.ts';
import { sharedTerminalCheckout } from '../live/terminal.ts';

const chatId = z.uuid();
const tab = z.uuid();
const cursor = z.int().nonnegative();
const grid = z.strictObject({ cols: z.int().min(10).max(300), rows: z.int().min(2).max(160) });
export const terminalActions = [
  ...launchActions,
  z.strictObject({
    type: z.literal('terminal.read'),
    chatId,
    tab: tab.optional(),
    since: cursor.optional(),
    size: grid.optional()
  }),
  z.strictObject({ type: z.literal('terminal.control'), chatId, tab }),
  z.strictObject({
    type: z.literal('terminal.write'),
    chatId,
    tab,
    grant: z.uuid(),
    seq: z.int().positive(),
    data: z.string().min(1).max(4096)
  }),
  z.strictObject({
    type: z.literal('terminal.end'),
    chatId,
    tab,
    grant: z.uuid(),
    seq: z.int().positive()
  }),
  z.strictObject({ type: z.literal('terminal.release'), chatId, tab })
] as const;

// Only a signed-in desktop window knows a link. Phones see a separate random tab ID.
const link = z.uuid();
const dimension = z.int().min(1).max(1000);
const session = z.string().max(128);
const frame = z.strictObject({
  data: z.string().max(175000).base64(),
  next: cursor,
  reset: z.boolean(),
  exitCode: z.int().nonnegative().nullable()
});
export const desktopActions = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('devices'), session }),
  z.strictObject({
    action: z.literal('share'),
    session,
    phone: z.string().max(64),
    pty: z.string().regex(/^[0-9a-f]{64}$/),
    title: z.string().min(1).max(96),
    cols: dimension,
    rows: dimension,
    alive: z.boolean()
  }),
  z.strictObject({ action: z.literal('poll'), link, version: cursor }),
  z.strictObject({ action: z.literal('claim'), link, id: z.uuid() }),
  z.strictObject({ action: z.literal('finish'), link, id: z.uuid(), frame: frame.optional() }),
  z.strictObject({ action: z.literal('decide'), link, request: z.uuid(), allow: z.boolean() }),
  z.strictObject({ action: z.literal('release'), link }),
  z.strictObject({ action: z.literal('stop'), link })
]);
type DesktopAction = z.infer<typeof desktopActions>;
type Frame = z.infer<typeof frame>;
export type Device = { key: string; label: string; identity: string; connected: boolean };
type Task =
  | { id: string; since: number; size?: z.infer<typeof grid> }
  | { id: string; data: string }
  | { id: string; end: true };
type Input = { grant: string; seq: number; expires: number; seen: number };
export type Share = {
  phoneStart?: string;
  attempt?: string;
  awaitingRead?: boolean;
  link: string;
  device: string;
  identity: string;
  pty: string;
  chat: string;
  session: string;
  checkout: string;
  tab: TerminalSnapshot['tabs'][number];
  expires: number;
  seen: number;
  version: number;
  wake?: () => void;
  job?: {
    task: Task;
    active: () => boolean;
    handed: boolean;
    claimed: boolean;
    done: (value?: Frame) => void;
    fail: () => void;
  };
  pending?: { id: string; expires: number };
  denied?: boolean;
  input?: Input;
};

function changed(s: Share) {
  s.version++;
  s.wake?.();
}
function release(s: Share) {
  if (s.pending || s.input) {
    s.pending = undefined;
    s.input = undefined;
    s.awaitingRead = false;
    if (s.job && !('since' in s.job.task)) s.job.fail();
    changed(s);
  }
}
function requireLive(ok: unknown): asserts ok {
  if (!ok) throw Error('Terminal sharing unavailable');
}

// Keep one in-flight request per tab. Never save output, cache input or resend a write.
export function terminalShares(
  scope: (chat: string, session: string) => Promise<string | undefined> = sharedTerminalCheckout,
  now = Date.now,
  store = terminalPermissions
) {
  const shares = new Map<string, Share>();
  const starts = terminalStarts(shares, scope, now, stop, release, changed, store);
  function stop(s: Share) {
    shares.delete(s.link);
    release(s);
    s.job?.fail();
    s.wake?.();
  }
  function disconnect(device?: string, forget = false, chat?: string) {
    starts.disconnect(device, chat);
    for (const s of shares.values()) {
      if ((device && s.device !== device) || (chat && s.chat !== chat)) continue;
      if (!device || forget) stop(s);
      else {
        release(s);
        s.job?.fail();
      }
    }
  }
  function prune() {
    starts.prune();
    const time = now();
    for (const s of shares.values()) {
      if (s.expires <= time || s.seen + 30_000 <= time) stop(s);
      else if (s.pending && s.pending.expires <= time) {
        s.denied = true;
        release(s);
      } else if (s.input && (s.input.expires <= time || s.input.seen + 20_000 <= time)) release(s);
    }
  }
  async function valid(s: Share) {
    const current = await scope(s.chat, s.session);
    prune();
    if (current !== s.checkout) stop(s);
    requireLive(shares.get(s.link) === s);
  }
  async function desktop(chat: string, action: DesktopAction, devices: () => Device[]) {
    prune();
    if (action.action === 'devices') {
      const peers = devices();
      const phones =
        peers.length && (await scope(chat, action.session))
          ? peers.filter((d) => d.connected).map(({ key, label }) => ({ key, label }))
          : [];
      return { phones, paired: !!peers.length };
    }
    if (action.action === 'share') {
      const checked = await scope(chat, action.session);
      const peer = devices().find((d) => d.connected && d.key === action.phone);
      requireLive(
        checked &&
          peer &&
          // A local poll occupies a WebView HTTP connection. Reserve room for chats and the drawer.
          shares.size < 3 &&
          !Array.from(shares.values()).some((s) => s.pty === action.pty)
      );
      const id = randomUUID();
      const { title, cols, rows, alive } = action;
      shares.set(id, {
        link: id,
        device: peer.key,
        identity: peer.identity,
        pty: action.pty,
        chat,
        session: action.session,
        checkout: checked,
        tab: { id: randomUUID(), title, cols, rows, alive },
        expires: now() + 30 * 60_000,
        seen: now(),
        version: 0
      });
      record('phone.action', { operation: 'session', outcome: 'ok' });
      return { link: id };
    }
    const s = shares.get(action.link);
    requireLive(s && s.chat === chat);
    if (action.action === 'stop') {
      stop(s);
      return {};
    }
    if (action.action === 'release') {
      release(s);
      return {};
    }
    if (action.action === 'claim') {
      // A suspended desktop must never deliver old input after waking.
      await valid(s);
      const job = s.job;
      if (!job || job.task.id !== action.id) return {};
      requireLive(job.handed && !job.claimed && !('since' in job.task) && job.active() && s.input);
      job.claimed = true;
      const until = Math.min(s.input.expires, now() + 1000);
      if ('end' in job.task) {
        requireLive(s.phoneStart);
        return { end: true, until };
      }
      return { data: job.task.data, until };
    }
    if (action.action === 'finish') {
      const job = s.job;
      // A phone can leave while the native reader waits for output.
      if (!job || job.task.id !== action.id) return {};
      requireLive(job.handed);
      requireLive('since' in job.task ? !!action.frame : job.claimed && !action.frame);
      if (action.frame?.exitCode != null) {
        s.tab.alive = false;
        release(s);
      }
      if ('since' in job.task && job.task.size) Object.assign(s.tab, job.task.size);
      job.done(action.frame);
      if ('end' in job.task) stop(s);
      return {};
    }
    if (action.action === 'decide') {
      await valid(s);
      requireLive(
        s.pending?.id === action.request &&
          devices().some((d) => d.connected && d.key === s.device && d.identity === s.identity)
      );
      s.pending = undefined;
      s.denied = !action.allow;
      if (action.allow)
        s.input = { grant: randomUUID(), expires: now() + 300_000, seq: 1, seen: now() };
      changed(s);
      record('phone.action', { operation: 'approval', outcome: action.allow ? 'ok' : 'blocked' });
      return {};
    }
    requireLive(!s.wake);
    s.seen = now();
    if (!s.job && s.version === action.version)
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => s.wake?.(), 8_000);
        s.wake = () => {
          clearTimeout(timer);
          s.wake = undefined;
          resolve();
        };
      });
    await valid(s);
    const job = s.job;
    if (job) {
      if (job.handed || !job.active()) {
        job.fail();
        release(s);
        return { version: s.version, pending: s.pending?.id, controlling: !!s.input };
      }
      job.handed = true;
    }
    const task = job && !('since' in job.task) ? { id: job.task.id } : job?.task;
    return { version: s.version, pending: s.pending?.id, controlling: !!s.input, task };
  }

  async function run(s: Share, task: Task, active: () => boolean) {
    requireLive(!s.job && active());
    return new Promise<Frame | undefined>((resolve, reject) => {
      const timeout = setTimeout(() => {
        s.job?.fail();
        release(s);
      }, 6000);
      function clear() {
        clearTimeout(timeout);
        s.job = undefined;
      }
      s.job = {
        task,
        active,
        handed: false,
        claimed: false,
        done(value) {
          clear();
          resolve(value);
        },
        fail() {
          clear();
          reject(Error('Terminal request expired'));
        }
      };
      s.wake?.();
    });
  }

  async function phone(
    action: TerminalAction,
    device: string,
    active: () => boolean,
    identity: string
  ): Promise<Result> {
    prune();
    requireLive(active() && identity);
    if (
      action.type === 'terminal.challenge' ||
      action.type === 'terminal.start' ||
      action.type === 'terminal.cancel'
    )
      return { terminal: await starts.phone(action, device, active, identity) };
    if (action.type === 'terminal.read' && action.size) requireLive(action.tab);
    const mine = Array.from(shares.values()).filter(
      (s) => s.device === device && s.identity === identity
    );
    const chat = mine.filter((s) => s.chat === action.chatId);
    const target = chat.find((s) => s.tab.id === action.tab);
    for (const s of mine)
      if (
        s !== target &&
        (action.type === 'terminal.read' || action.type === 'terminal.control') &&
        !(
          s.awaitingRead &&
          action.type === 'terminal.read' &&
          !action.tab &&
          s.chat === action.chatId
        )
      )
        release(s);
    const tabs = chat.map((s) => ({ ...s.tab }));
    if (action.type === 'terminal.read' && !action.tab) {
      await Promise.all(chat.map(valid));
      requireLive(active());
      return {
        terminal: { tabs, canStart: true, ...starts.state(device, identity, action.chatId) }
      };
    }
    requireLive(target);
    const s = target;
    const result: TerminalSnapshot = {
      tabs,
      tab: s.tab.id,
      ...(s.phoneStart ? { launchTab: s.tab.id, managed: true } : {})
    };
    if (action.type === 'terminal.release') {
      release(s);
      return { terminal: result };
    }
    await valid(s);
    requireLive(active());
    if (action.type === 'terminal.control') {
      requireLive(!s.phoneStart && s.tab.alive && !s.pending && !s.input);
      s.pending = { id: randomUUID(), expires: now() + 45_000 };
      s.denied = false;
      changed(s);
    } else if (action.type === 'terminal.write' || action.type === 'terminal.end') {
      requireLive(action.type !== 'terminal.end' || s.phoneStart);
      requireLive(
        s.tab.alive &&
          s.input &&
          action.grant === s.input.grant &&
          action.seq === s.input.seq &&
          !s.job
      );
      const input = s.input;
      input.seq++;
      const authorized = () => active() && input === s.input;
      if (action.type === 'terminal.end') {
        await run(s, { id: randomUUID(), end: true }, authorized);
        record('phone.action', { operation: 'session', outcome: 'ok' });
        return {
          terminal: { tabs: tabs.filter((t) => t.id !== s.tab.id), tab: s.tab.id, ended: true }
        };
      }
      await run(s, { id: randomUUID(), data: action.data }, authorized);
      requireLive(input === s.input);
    } else {
      const size = action.size;
      requireLive(!size || s.phoneStart);
      const resize = size && s.tab.alive && (size.cols !== s.tab.cols || size.rows !== s.tab.rows);
      const data = await run(
        s,
        { id: randomUUID(), since: action.since ?? 0, ...(resize ? { size } : {}) },
        active
      );
      requireLive(data);
      const bytes = Buffer.from(data.data, 'base64');
      const part = bytes.subarray(0, 24 * 1024);
      result.data = part.toString('base64');
      result.next = data.next - bytes.length + part.length;
      result.reset = data.reset;
      if (part.length === bytes.length && data.exitCode !== null) result.exitCode = data.exitCode;
      if (resize || !s.tab.alive) result.tabs = chat.map((c) => ({ ...c.tab }));
    }
    if (action.type === 'terminal.read') {
      await valid(s);
      s.awaitingRead = false;
    }
    prune();
    requireLive(active() && shares.has(s.link));
    if (s.input) {
      const { grant, seq, expires } = s.input;
      s.input.seen = now();
      Object.assign(result, { grant, seq, expires });
    } else if (s.pending) result.pending = true;
    else if (s.denied) result.denied = true;
    return { terminal: result };
  }
  return { desktop, phone, disconnect, prune, starts };
}

const shares = terminalShares();
export const terminalLaunch = shares.starts;
export const phoneTerminal = shares.phone;
export const desktopTerminal = shares.desktop;
export const disconnectTerminal = shares.disconnect;
