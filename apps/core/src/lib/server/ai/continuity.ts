import { providers } from '../../chats/providers.ts';
import { createHash } from 'node:crypto';
import { rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { todayDate, todayLine } from '../today.ts';
import { AI_NAME } from '../../chats/progress.ts';
import type { HeardTurn } from '../chat/history.ts';
import type { AgentChoice } from '@uuli/contract';

type Held = { state: unknown; close: () => void; healthy: () => boolean };
type Idle = {
  key: string;
  scope: string;
  background: string;
  clock?: string;
  held: Held;
  remove: () => void;
};
const idle = new Map<string, Idle>();
const latest = new Map<string, symbol>();
const digest = (x: unknown) => createHash('sha256').update(JSON.stringify(x)).digest('hex');
// The provider holds the exchange in memory. The lookup key needs only a digest.
// Keep role boundaries in the digest even if a message contains a history heading.
const exchangeKey = (key: string, turns: HeardTurn[]) =>
  digest([key, turns.map(({ role, text }) => [role, text])]);
function dispose(folder: string, stop: () => void) {
  let closed = false;
  return () => {
    if (closed) return;
    closed = true;
    try {
      stop();
    } catch {
      /* The idle process may already have exited. */
    }
    try {
      rmSync(folder, { recursive: true, force: true, maxRetries: 2 });
    } catch {
      /* The abandoned-folder sweep handles a busy temporary home. */
    }
  };
}
export function hasIdleThread(chat: string) {
  return idle.has(chat);
}

export function retireThread(chat: string) {
  latest.delete(chat);
  const slot = idle.get(chat);
  slot?.remove();
  slot?.held.close();
}

// Compare only complete exchanges that are still present verbatim after sealing. If any
// line was dropped, masked, edited or replaced the fresh request must stand on its own.
export function plainHistory(turns: HeardTurn[], provider: AgentChoice['cli']) {
  let lines = '';
  for (const [i, t] of turns.entries()) {
    if (t.lead || t.writes || t.steps?.length || (t.provider && t.provider !== provider))
      return null;
    lines +=
      (i ? '\n' : 'The conversation so far:\n') +
      (t.role === 'uuli'
        ? 'Uuli via ' + AI_NAME[provider] + ' said, not a source: '
        : 'They said: ') +
      t.text;
  }
  return lines;
}

function identity(path: string) {
  const f = statSync(path);
  return [path, f.dev, f.ino, f.size, f.mtimeMs, f.ctimeMs];
}

export function beginThread(
  chat: string,
  signal: AbortSignal,
  cwd: string,
  onReuse: () => void,
  spec?: {
    agent: AgentChoice;
    context: unknown;
    now?: Date;
    prompt: string;
    question: string;
    turns: HeardTurn[];
    // Only used to compare with a live thread. Never put this into a cold request.
    resume?: HeardTurn[];
    state?: (phase: string) => void;
  }
) {
  const previous = idle.get(chat);
  previous?.remove();
  const generation = Symbol();
  latest.set(chat, generation);
  let held = previous?.held;
  let key: string | undefined;
  let offered = false;
  let resumed = false;
  let blocked = false;
  const lines = spec && plainHistory(spec.turns, spec.agent.cli);
  const question = 'Question: ' + spec?.question;
  const suffix = (lines ? lines + '\n\n' : '') + question;
  const eligible =
    spec &&
    providers[spec.agent.cli].supportsThreadResume &&
    lines != null &&
    spec.prompt.endsWith(suffix) &&
    !signal.aborted;
  const prefix = spec?.prompt.slice(0, -suffix.length) ?? '';
  // Only the exact clock line from this sealed request can move into the follow-up.
  // Keep the day, time zone, calendar and every byte of other context in the match.
  const now = spec?.now;
  const clock = now && todayLine(now);
  const timed = clock && prefix.startsWith(clock + '\n\n');
  const background = digest(
    timed && now
      ? [
          todayDate(now),
          now.getTimezoneOffset(),
          Intl.DateTimeFormat().resolvedOptions().timeZone,
          prefix.slice(clock.length)
        ]
      : prefix
  );
  const refresh = timed && previous && previous.clock !== clock;
  let scope = '';
  const drop = () => {
    held?.close();
    held = undefined;
  };
  if (!eligible) drop();
  spec?.state?.(eligible ? 'pending' : lines === null ? 'history' : 'unmatched');
  return {
    question: refresh ? clock + '\n\n' + question : question,
    block(reason: 'tool' | 'request' | 'item' | 'cancelled' | 'cleanup') {
      if (!blocked && key) spec?.state?.(reason);
      blocked = true;
    },
    claim<T>(executable: string, tools: unknown): T | undefined {
      if (!eligible || !spec || signal.aborted || latest.get(chat) !== generation) {
        drop();
        return;
      }
      try {
        const profile = spec.agent.profileDir ?? join(homedir(), '.codex');
        const account =
          spec.agent.cli === 'codex'
            ? [
                identity(join(profile, 'auth.json')),
                statSync(join(profile, 'config.toml'), { throwIfNoEntry: false })?.mtimeMs
              ]
            : null;
        scope = digest([spec.context, spec.agent, identity(executable), account, tools]);
        key = digest([scope, background]);
      } catch {
        spec.state?.('identity');
        drop();
        return;
      }
      if (
        !held ||
        !held.healthy() ||
        previous?.key !== exchangeKey(key, spec.resume ?? spec.turns)
      ) {
        if (previous)
          spec.state?.(
            !held?.healthy()
              ? 'closed'
              : previous.scope !== scope
                ? 'config'
                : previous.background !== background
                  ? 'background'
                  : 'exchange'
          );
        drop();
        spec.state?.(previous ? 'context' : 'cold');
        // Start with the complete, newly sealed prompt. A successful cold
        // start can serve the next question even after an idle timeout.
        return;
      }
      if (refresh) spec.state?.('clock');
      resumed = true;
      onReuse();
      return held.state as T;
    },
    get possible() {
      return !!key && !blocked && !signal.aborted && latest.get(chat) === generation;
    },
    offer(state: unknown, close: () => void, healthy: () => boolean) {
      if (!held) held = { state, healthy, close: dispose(cwd, close) };
      held.state = state;
      offered = true;
    },
    finish(answer?: unknown) {
      const current = latest.get(chat) === generation;
      if (current) latest.delete(chat);
      const a = answer as
        { answer?: unknown; sources?: unknown[]; permissions?: unknown[] } | undefined;
      if (
        !offered ||
        !current ||
        !key ||
        !spec ||
        !held?.healthy() ||
        blocked ||
        signal.aborted ||
        typeof a?.answer !== 'string' ||
        !a.answer ||
        a.sources?.length ||
        a.permissions?.length
      ) {
        if (eligible && key && !blocked) spec?.state?.(!offered ? 'unavailable' : 'discarded');
        drop();
        return false;
      }
      const next = exchangeKey(key, [
        ...(resumed && spec.resume ? spec.resume : spec.turns),
        { role: 'you', text: spec.question },
        { role: 'uuli', text: a.answer }
      ]);
      spec.state?.('held');
      const retained = held;
      const expire = () => retireThread(chat);
      const timer = setTimeout(expire, 90_000);
      timer.unref();
      signal.addEventListener('abort', expire, { once: true });
      idle.set(chat, {
        key: next,
        scope,
        background,
        clock: timed ? clock : undefined,
        held: retained,
        remove() {
          clearTimeout(timer);
          signal.removeEventListener('abort', expire);
          idle.delete(chat);
        }
      });
      if (idle.size > 3) retireThread(idle.keys().next().value!);
      return !resumed;
    }
  };
}
export type ThreadLease = ReturnType<typeof beginThread>;
