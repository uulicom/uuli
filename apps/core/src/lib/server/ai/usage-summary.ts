import type { AccessChoice } from '@uuli/contract';
import { memory } from '@uuli/memory';
import { AI_NAME } from '../../chats/progress.ts';
import { profiles } from '../chat-models.ts';
import { providerHealth } from './health.ts';
import { planUsage, workerLimited } from './plan-usage.ts';
import type { Span } from '../../usage/span.ts';
import { PLANNED } from '../../usage/subscriptions.ts';
import { tokenSummary } from './usage.ts';

// The AIs sold as a plan. Local models and ACP agents have no limit or fee to show.
const planned = new Set<string>(PLANNED);

/** The connected accounts that could have a plan. */
export async function planProfiles() {
  const access = await (await memory()).getSetting<AccessChoice>('access');
  // Private mode uses local models only, and those have no plan.
  if (!access?.agent || access.privateMode) return [];
  return (await profiles(access.agent)).filter((p) => planned.has(p.agent.cli));
}

// Only what a provider already told this process. Never ask one here: opening a hover must not
// start a CLI or send a request. Null means unknown, including after a reading expires.
export async function planLimits(now = Date.now()) {
  return (await planProfiles()).map(({ id, label, agent }) => {
    const signedOut = providerHealth(agent)?.issue === 'sign-in';
    return {
      id,
      label,
      cli: agent.cli,
      provider: AI_NAME[agent.cli],
      usage: signedOut ? null : (planUsage(agent, now) ?? null),
      // The scheduler's own answer. It can be set while the windows shown still have room, or
      // with no usage at all. Left out means no known limit, not that there is room.
      ...(!signedOut && workerLimited(agent, false, now) ? { limited: true } : {})
    };
  });
}

export async function usageSummary(span: Span, now = new Date()) {
  const [tokens, plans] = await Promise.all([tokenSummary(span, now), planLimits(+now)]);
  return { ...tokens, plans };
}
export type UsageSummary = Awaited<ReturnType<typeof usageSummary>>;
