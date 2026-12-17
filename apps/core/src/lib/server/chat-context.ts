import { AsyncLocalStorage } from 'node:async_hooks';
import type { AccessChoice, AgentChoice } from '@uuli/contract';
import type { ChatTarget } from './chat-models.ts';

// Keep the chosen login local to one answer, including its tools and setup continuations.
// Always re-read the live privacy switches. Changing the main login invalidates a running turn.
const answering = new AsyncLocalStorage<ChatTarget>();
export const withChatTarget = <T>(target: ChatTarget, run: () => T) => answering.run(target, run);
export const currentTarget = () => answering.getStore();
export function sameProfile(a?: AgentChoice, b?: AgentChoice) {
  return a?.cli === b?.cli && a?.profileDir === b?.profileDir;
}
export function chatAccess(access: AccessChoice | null) {
  const target = currentTarget();
  if (!target || !access) return access;
  if (access.privateMode || !sameProfile(access.agent, target.primary)) return null;
  return sameProfile(target.agent, target.primary)
    ? access
    : { ...access, agent: target.agent, agentTools: false, agentOwnSetup: false };
}
