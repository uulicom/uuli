import { claudeMessage, isClaudeStop } from '../../chats/claude-recovery.ts';
import { isLocalStop, localStops } from './local-stop.ts';
import { AI_NAME, signInMessage } from '../../chats/progress.ts';
import { record } from '../diagnostics.ts';
import { randomUUID } from 'node:crypto';
import type { AccessChoice, AgentChoice } from '@uuli/contract';
import { defaultProfileDir } from '@uuli/funnel';
import { NO_HOME, readHome } from '../homes.ts';

type Issue = 'sign-in' | 'limit' | 'unavailable';
type Health = {
  id: string;
  issue: Issue;
  accessFailed?: boolean;
  failures: number;
  retryAt: number;
};

// An outage belongs to one login. Never retain the provider's output or the request.
const profiles = new Map<string, { completed: number; problem?: Health }>();
export const providerKey = (agent: AgentChoice) =>
  JSON.stringify([
    agent.cli,
    agent.profileDir || defaultProfileDir(readHome() ?? NO_HOME, agent.cli)
  ]);
let sequence = 0;

export function providerHealth(agent: AgentChoice) {
  return profiles.get(providerKey(agent))?.problem;
}

export function providerNotice(access: AccessChoice | null | undefined) {
  const agent = access?.agent;
  if (access?.privateMode || !agent || agent.cli === 'ollama' || agent.cli === 'lmstudio') return;
  const state = providerHealth(agent);
  if (!state?.retryAt) return;
  const { id, issue, failures, retryAt } = state;
  return {
    id,
    cli: agent.cli,
    issue,
    failures,
    retryAt,
    ...(state.accessFailed ? { accessFailed: true } : {})
  };
}

export function sortingPaused(agent: AgentChoice, now = Date.now()) {
  return (providerHealth(agent)?.retryAt ?? 0) > now;
}

export function recovered(agent: AgentChoice, id: string) {
  if (providerHealth(agent)?.id !== id) return;
  profiles.set(providerKey(agent), { completed: ++sequence });
  record('provider.health', { provider: agent.cli, reason: 'verified', failures: 0, retryInMs: 0 });
}

// Keep foreground calls available. Only a real response or a completed sign-in clears the pause.
export function trackRequest(agent: AgentChoice) {
  const started = ++sequence;
  const k = providerKey(agent);

  return (
    result: { ok: true } | { ok: false; why: string; accessFailed?: boolean },
    now = Date.now()
  ) => {
    if (
      (agent.cli === 'ollama' || agent.cli === 'lmstudio') &&
      !result.ok &&
      result.why !== 'sign-in'
    )
      return;
    // A chat setting or one declined request says nothing about background availability.
    if (
      !result.ok &&
      result.why.startsWith('claude-') &&
      result.why !== 'claude-startup' &&
      result.why !== 'claude-stopped'
    )
      return;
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
        ...(issue === 'unavailable' && result.accessFailed ? { accessFailed: true } : {}),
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
  if (agent.cli === 'claude' && isClaudeStop(why)) return claudeMessage(why);
  if (isLocalStop(why)) return localStops[why];
  if (why === 'sign-in') return signInMessage(agent.cli);
  const name = AI_NAME[agent.cli];
  if (why === 'limit')
    return `${name} reported a usage limit. Try again later or choose another AI in Settings.`;
  return fallback;
}
