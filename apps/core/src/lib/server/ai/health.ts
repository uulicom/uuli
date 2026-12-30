import { claudeMessage, isClaudeStop } from '../../chats/claude-recovery.ts';
import { isLocalStop, localStops } from './local-stop.ts';
import { AI_NAME, signInMessage } from '../../chats/progress.ts';
import { record } from '../diagnostics.ts';
import { randomUUID } from 'node:crypto';
import type { AccessChoice, AgentChoice } from '@uuli/contract';
import { defaultProfileDir } from '@uuli/funnel';
import { NO_HOME, readHome } from '../homes.ts';

/** How long background sorting must remain paused before Uuli escalates to an alert. */
export const SORT_STALL_MS = 3_600_000;

type Issue = 'sign-in' | 'limit' | 'unavailable';
type Health = {
  id: string;
  issue: Issue;
  accessFailed?: boolean;
  failures: number;
  retryAt: number;
  /** Timestamp when the current uninterrupted pause began, or 0 before the pause threshold. */
  since: number;
};

export interface ProviderNotice {
  id: string;
  cli: Exclude<AgentChoice['cli'], 'ollama' | 'lmstudio'>;
  issue: Issue;
  accessFailed?: boolean;
  failures: number;
  retryAt: number;
  since: number;
  stalled: boolean;
}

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

export function providerNotice(
  access: AccessChoice | null | undefined,
  now = Date.now()
): ProviderNotice | undefined {
  const agent = access?.agent;
  if (access?.privateMode || !agent || agent.cli === 'ollama' || agent.cli === 'lmstudio') return;
  const state = providerHealth(agent);
  if (!state?.retryAt) return;
  const { id, issue, failures, retryAt, since } = state;
  return {
    id,
    cli: agent.cli,
    issue,
    failures,
    retryAt,
    since,
    stalled: since > 0 && now - since >= SORT_STALL_MS,
    ...(state.accessFailed ? { accessFailed: true } : {})
  };
}

/** The active stall notice when AI sorting is on and has been stopped for at least an hour. */
export function sortingStalled(
  access: AccessChoice | null | undefined,
  watch: { on: boolean; aiSort: boolean },
  now = Date.now()
): ProviderNotice | undefined {
  if (!watch.on || !watch.aiSort) return;
  const notice = providerNotice(access, now);
  return notice?.stalled ? notice : undefined;
}

/** Fixed alert copy for the menu bar and silent Mac notification, with no personal content. */
export function sortingAlert(notice: Pick<ProviderNotice, 'cli' | 'issue' | 'accessFailed'>) {
  const name = AI_NAME[notice.cli];
  const title = 'Background sorting stopped.';
  if (notice.issue === 'sign-in')
    return {
      menu: `Sign in to ${name}. Background sorting stopped.`,
      title,
      body: `Sign in to ${name} again to resume sorting new messages.`
    };
  if (notice.issue === 'limit')
    return {
      menu: `${name} hit a limit. Background sorting stopped.`,
      title,
      body: `${name} hit a usage limit. Sorting has been stopped over an hour.`
    };
  if (notice.accessFailed)
    return {
      menu: `${name} was blocked. Background sorting stopped.`,
      title,
      body: `Permission was denied for ${name}. Open Uuli to check.`
    };
  return {
    menu: 'Background sorting stopped. Open Uuli to check.',
    title,
    body: `${name} could not sort messages for over an hour. Open Uuli.`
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
    // A chat setting, a changed ACP binary or one declined request says nothing about background availability.
    if (
      !result.ok &&
      (result.why === 'binary_changed' ||
        (result.why.startsWith('claude-') &&
          result.why !== 'claude-startup' &&
          result.why !== 'claude-stopped'))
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
    const since = delay ? current?.since || now : (current?.since ?? 0);
    const stalled = since > 0 && now - since >= SORT_STALL_MS;
    record(
      'provider.health',
      {
        provider: agent.cli,
        reason: issue,
        failures,
        retryInMs: delay,
        ...(stalled ? { stalled: true } : {})
      },
      'warn'
    );
    profiles.set(k, {
      completed: started,
      problem: {
        id: current?.issue === issue ? current.id : randomUUID(),
        issue,
        failures,
        ...(issue === 'unavailable' && result.accessFailed ? { accessFailed: true } : {}),
        retryAt: delay ? now + delay : 0,
        since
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
  if (why === 'binary_changed')
    return 'This ACP agent changed on your computer. Open Settings, AI providers and choose Re-verify.';
  if (why === 'sign-in') return signInMessage(agent.cli);
  const name = AI_NAME[agent.cli];
  if (why === 'limit')
    return `${name} reported a usage limit. Try again later or choose another AI in Settings.`;
  return fallback;
}
