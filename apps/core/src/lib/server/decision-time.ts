import { powerClock } from './live/power.ts';
import { AsyncLocalStorage } from 'node:async_hooks';

type Pause = () => () => void;

// An MCP request runs in a different async context from the provider that sent it.
// Only the provider shares its timer across requests. Parallel tools stay independent.
const tools = new AsyncLocalStorage<Pause[]>();
const providers = new Map<string, Set<Pause>>();

export function watchDecisions(scope: string, pause: Pause) {
  const group = providers.get(scope) ?? new Set<Pause>();
  group.add(pause);
  providers.set(scope, group);
  return () => {
    group.delete(pause);
    if (!group.size && providers.get(scope) === group) providers.delete(scope);
  };
}

/** Keep the remaining execution budget across any number of overlapping questions. */
export function activeDeadline(ms: number, expire: () => void, scope?: string) {
  let remaining = ms;
  let started = Date.now();
  let waiting = 0;
  let stopped = false;
  let timer = setTimeout(finish, remaining);

  function stop() {
    stopped = true;
    clearTimeout(timer);
    unregister?.();
    powerOff();
  }

  function finish() {
    stop();
    expire();
  }

  function pause() {
    if (!stopped && ++waiting === 1) {
      clearTimeout(timer);
      remaining -= Math.max(0, Date.now() - started);
    }
    return () => {
      if (stopped || --waiting) return;
      started = Date.now();
      timer = setTimeout(finish, Math.max(0, remaining));
    };
  }

  let resume: (() => void) | undefined;
  const powerOff = powerClock.on((event) => {
    if (event === 'system:will-sleep') resume = pause();
    else {
      resume?.();
      resume = undefined;
    }
  });
  const unregister = scope ? watchDecisions(scope, pause) : undefined;
  return {
    stop,
    run: <T>(work: () => T) => tools.run([...(tools.getStore() ?? []), pause], work)
  };
}

/** Call the returned function on every exit, including cancellation and Stop. */
export function pauseForDecision(scope: string | null) {
  const pauses = new Set(tools.getStore());
  if (scope) for (const pause of providers.get(scope) ?? []) pauses.add(pause);
  const resumes = Array.from(pauses, (pause) => pause());
  return () => {
    for (const resume of resumes.splice(0)) resume();
  };
}
