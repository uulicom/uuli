import { record } from '../diagnostics.ts';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { AccessChoice, AgentChoice } from '@uuli/contract';
import { NO_HOME, readHome } from '../homes.ts';

type Issue = 'sign-in' | 'limit' | 'unavailable';
type Health = {
  id: string;
  issue: Issue;
  failures: number;
  retryAt: number;
};

// An outage belongs to one login. Never retain the provider's output or the request.
const profiles = new Map<string, { completed: number; problem?: Health }>();
const key = (agent: AgentChoice) =>
  JSON.stringify([agent.cli, agent.profileDir || join(readHome() ?? NO_HOME, '.' + agent.cli)]);
let sequence = 0;

export function providerHealth(agent: AgentChoice) {
  return profiles.get(key(agent))?.problem;
}

export function providerNotice(access: AccessChoice | null | undefined) {
  const agent = access?.agent;
  if (access?.privateMode || !agent || agent.cli === 'grok') return;
  const state = providerHealth(agent);
  if (!state?.retryAt) return;
  const { id, issue, failures, retryAt } = state;
  return { id, cli: agent.cli, issue, failures, retryAt };
}

export function sortingPaused(agent: AgentChoice, now = Date.now()) {
  return (providerHealth(agent)?.retryAt ?? 0) > now;
}

export function recovered(agent: AgentChoice, id: string) {
  if (providerHealth(agent)?.id !== id) return;
  profiles.set(key(agent), { completed: ++sequence });
  record('provider.health', { provider: agent.cli, reason: 'verified', failures: 0, retryInMs: 0 });
}

// Keep foreground calls available. Only a real response or a completed sign-in clears the pause.
export function trackRequest(agent: AgentChoice) {
  const started = ++sequence;
  const k = key(agent);

  return (result: { ok: true } | { ok: false; why: string }, now = Date.now()) => {
    if (agent.cli !== 'claude' && agent.cli !== 'codex') return;
    // A late result must not undo a newer success, failure or browser login.
    const state = profiles.get(k);
    if (state && state.completed > started) return;
    const current = state?.problem;
    if (result.ok) {
      if (current)
        record('provider.health', {
          provider: agent.cli,
          reason: 'recovered',
          failures: current.failures,
          retryInMs: 0
        });
      profiles.set(k, { completed: started });
      return;
    }
    // A transient failure cannot tell us whether a previously rejected login now works.
    const issue =
      result.why === 'sign-in' || result.why === 'limit'
        ? result.why
        : (current?.issue ?? 'unavailable');
    const failures = current?.issue === issue ? current.failures + 1 : 1;
    const threshold = issue === 'unavailable' ? 3 : 1;
    const firstDelay = issue === 'unavailable' ? 60_000 : 300_000;
    const delay =
      failures < threshold
        ? 0
        : Math.min(3_600_000, firstDelay * 2 ** Math.min(6, failures - threshold));
    record(
      'provider.health',
      { provider: agent.cli, reason: issue, failures, retryInMs: delay },
      'warn'
    );
    profiles.set(k, {
      completed: started,
      problem: {
        id: current?.issue === issue ? current.id : randomUUID(),
        issue,
        failures,
        retryAt: delay ? now + delay : 0
      }
    });
  };
}

export function providerMessage(
  agent: AgentChoice,
  why: string,
  fallback = "Your AI didn't answer just now. Try again."
) {
  if (agent.cli !== 'claude' && agent.cli !== 'codex') return fallback;
  const name = agent.cli === 'claude' ? 'Claude' : 'Codex';
  if (why === 'sign-in')
    return `Uuli couldn’t use your ${name} sign-in. Sign in again in Uuli, then retry.`;
  if (why === 'limit')
    return `${name} reported a usage limit. Try again later or choose another AI in Settings.`;
  return fallback;
}
