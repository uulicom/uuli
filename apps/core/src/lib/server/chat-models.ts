import { refreshOnce } from './ai/model-catalog.ts';
import { AcpBinaryChangedError, acpProfiles } from './ai/acp/registry.ts';
import { lstatSync } from 'node:fs';
import { os } from '@uuli/platform';
import { isLocalProvider } from './gate/provider.ts';
import { clearPlan, planUsage } from './ai/plan-usage.ts';
import { refreshGrokPlanUsage } from './ai/grok.ts';
import { refreshAgyPlanUsage } from './ai/antigravity.ts';
import { hiddenModel, providerDrivers } from './ai/provider-driver.ts';
import { error } from '@sveltejs/kit';
import { defaultProfileDir, detectAgents } from '@uuli/funnel';
import type { AccessChoice, AgentChoice } from '@uuli/contract';
import { memory } from '@uuli/memory';
import { providerHealth } from './ai/health.ts';
import { pageAccess } from './live/page-access.ts';
import { profileId, grants, textLimit } from './mcp-grants.ts';
import { ownProfileDir, grokProfile } from './agent-env.ts';
import { readHome, NO_HOME, desktopDev } from './homes.ts';
import {
  modes,
  supportsAuto,
  modelOf,
  modelId,
  effortId,
  reasoningOf,
  type ChatChoice,
  type ChatProfile,
  type ModelChoice
} from '../chats/models.ts';

const object = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const empty = { model: '', effort: '' };

export function modelOptions(agent: AgentChoice) {
  return providerDrivers[agent.cli].discoverModels(agent);
}

export const chatChoiceKey = (chat: string) => 'chat-model:' + chat;
export const defaultsKey = (id: string) => 'chat-defaults:' + id;
export const idOf = (agent: AgentChoice) =>
  profileId({
    cli: agent.cli,
    profileDir: agent.profileDir ?? defaultProfileDir(readHome() ?? NO_HOME, agent.cli)
  });

// A Linux loopback model service can run without a folder in the user's home.
// Only use this for a local HTTP endpoint, never CLI config or tools.
// An existing entry (including a broken link) still needs the usual checks.
export function localWithoutFolder(
  agent: Required<Pick<AgentChoice, 'cli' | 'profileDir'>>,
  home: string
) {
  if (
    os !== 'linux' ||
    (agent.cli !== 'ollama' && agent.cli !== 'lmstudio') ||
    agent.profileDir !== defaultProfileDir(home, agent.cli)
  )
    return false;
  try {
    return !lstatSync(agent.profileDir, { throwIfNoEntry: false });
  } catch {
    return false;
  }
}

export async function profiles(primary: AgentChoice) {
  const home = readHome();
  if (!home) return [];
  const agents = await detectAgents({ home, foldersOnly: true });
  const mem = await memory();
  const registered = new Set(
    desktopDev()
      ? (
          await mem.db.query<{ key: string }>(
            "select key from settings where key like 'dev-ai:%' and value='true'::jsonb"
          )
        ).rows.map((r) => r.key)
      : (await grants()).map((g) => g.id)
  );
  const local = agents.flatMap((a) =>
    !a.path
      ? []
      : a.profiles.flatMap((p) => {
          const agent = { cli: a.cli, profileDir: p.dir };
          const id = idOf(agent);
          if (
            !ownProfileDir(p.dir, home) &&
            (id !== idOf(primary) || !localWithoutFolder(agent, home))
          )
            return [];
          if (a.cli === 'grok' && !grokProfile(p.dir)) return [];
          if (
            id !== idOf(primary) &&
            !registered.has(desktopDev() ? 'dev-ai:' + a.cli + ':' + p.dir : id)
          )
            return [];
          return [
            { id, label: p.label, agent: id === idOf(primary) ? primary : agent, mark: a.cli }
          ];
        })
  );
  return [...local, ...(await acpProfiles())];
}

async function details(agent: AgentChoice, label: string): Promise<ChatProfile> {
  const id = idOf(agent);
  const saved = await (await memory()).getSetting<ModelChoice>(defaultsKey(id));
  const health = providerHealth(agent);
  return {
    id,
    cli: agent.cli,
    ...(health?.issue === 'sign-in' ? { signInId: health.id } : {}),
    label,
    ...(await modelOptions(agent)),
    saved: saved?.effort === 'persistent' ? { ...saved, effort: '' } : (saved ?? empty)
  };
}

const discoveryIssues = new Map<string, 'cached' | 'verify'>();
export async function refreshProfile(id: string) {
  const access = await (await memory()).getSetting<AccessChoice>('access');
  if (!access?.agent || (access.privateMode && !isLocalProvider(access.agent.cli))) error(403);
  const agent = (await profiles(access.agent)).find((p) => p.id === id)?.agent;
  if (
    !agent ||
    (access.privateMode && !isLocalProvider(agent.cli)) ||
    providerHealth(agent)?.issue === 'sign-in'
  )
    error(409);
  return refreshOnce(agent, async () => {
    let ok = false;
    let changed = false;
    try {
      if (agent.cli === 'claude' || agent.cli === 'codex' || agent.cli === 'acp') {
        const { refreshNative, refreshAcp } = await import('./ai/model-refresh.ts');
        ok = agent.cli === 'acp' ? await refreshAcp(agent) : await refreshNative(agent);
      } else {
        const renewed =
          agent.cli !== 'grok' ||
          (await (await import('./ai/model-refresh.ts')).refreshGrok(agent));
        const result = await providerDrivers[agent.cli].discoverModels(agent, true);
        ok = renewed && (!result.discovery || result.discovery === 'empty');
      }
    } catch (e) {
      changed = e instanceof AcpBinaryChangedError;
    }
    if (ok || isLocalProvider(agent.cli)) discoveryIssues.delete(id);
    else discoveryIssues.set(id, changed ? 'verify' : 'cached');
    return ok;
  });
}

export async function catalog(chat?: string) {
  const mem = await memory();
  const access = await mem.getSetting<AccessChoice>('access');
  if (!access?.agent || (access.privateMode && !isLocalProvider(access.agent.cli)))
    return { profiles: [], primary: '', choice: null };
  return {
    primary: idOf(access.agent),
    profiles: await Promise.all(
      (await profiles(access.agent))
        .filter((p) => !access.privateMode || isLocalProvider(p.agent.cli))
        .map(async (p) => {
          const profile = await details(p.agent, p.label);
          if (p.agent.cli === 'acp' && p.mark && p.mark !== 'acp') profile.mark = p.mark;
          profile.discovery = discoveryIssues.get(profile.id) ?? profile.discovery;
          // Mirror the gate for this specific login, including any narrower profile limit.
          const limit = await textLimit(access, p.agent);
          if (limit) {
            profile.textLimit = limit;
            profile.limited = true;
          }
          if (profile.signInId) clearPlan(p.agent);
          else if (chat) {
            profile.usage = planUsage(p.agent);
            if (p.agent.cli === 'grok') void refreshGrokPlanUsage(p.agent).catch(() => {});
            if (!profile.usage && p.agent.cli === 'agy')
              void refreshAgyPlanUsage(
                p.agent,
                profile.saved.model || profile.inherited.model
              ).catch(() => {});
          }
          const scope = await pageAccess(profile.id, chat);
          if (scope) profile.pageAccess = scope;
          return profile;
        })
    ),
    choice: chat ? await mem.getSetting<ChatChoice>(chatChoiceKey(chat)) : null
  };
}

export function validChoice(p: ChatProfile, raw: unknown, pinned = false): ModelChoice | null {
  const { model, effort } = object(raw);
  if (typeof model !== 'string' || typeof effort !== 'string') return null;
  const m = modelOf(p, { model, effort });
  if (
    model !== modelId(model) ||
    effort !== effortId(effort) ||
    (!pinned && hiddenModel(p.models, model))
  )
    return null;
  if (effort === 'persistent' && (p.cli !== 'codex' || !m?.efforts.includes(effort))) return null;
  // A registered ACP agent must offer a new choice. Existing pins are checked again
  // against the live session before any prompt can leave.
  if (p.cli === 'acp' && !pinned && ((model && !m) || (effort && !m?.efforts.includes(effort))))
    return null;
  if (
    !m &&
    !pinned &&
    model &&
    p.cli === 'claude' &&
    !/^(?:claude-[a-z0-9]|(?:opus|sonnet|haiku|fable|opusplan|default)(?:\[1m\])?$)/i.test(model)
  )
    return null;
  if (effort && !m?.efforts.includes(effort)) {
    if (p.cli === 'lmstudio' || (p.cli === 'ollama' && !['low', 'medium', 'high'].includes(effort)))
      return null;
    if (p.cli === 'claude' && !['low', 'medium', 'high', 'xhigh', 'max'].includes(effort))
      return null;
    if (!pinned && m && p.cli !== 'claude' && !p.discovery) return null;
  }
  return { model, effort };
}

// Resolve worker defaults before the choice is saved, so the label, approvals
// and actual provider request all identify the same reasoning level.
export function workerEffort(profile: ChatProfile, pick: ModelChoice) {
  return profile.cli === 'agy' && modelOf(profile, pick)?.efforts.includes('medium')
    ? 'medium'
    : '';
}

export async function checkedChoice(
  raw: unknown,
  context: boolean | 'worker' = false,
  inheritAuto = false
): Promise<ChatChoice> {
  const settings = context === true;
  const { profile, override, mode } = object(raw);
  const { profiles, primary } = await catalog();
  const p = profiles.find((p) => p.id === profile);
  if (!p || (context === 'worker' && p.chatOnly) || (settings && primary !== profile))
    error(409, 'Check your AI profile in Settings.');
  const choice: ChatChoice = { profile: p.id };
  if (inheritAuto && mode === undefined && supportsAuto(p.cli)) choice.mode = 'auto';
  if (mode !== undefined) {
    const selected = modes.find((entry) => entry.value === mode);
    if (
      !selected ||
      settings ||
      (!supportsAuto(p.cli) &&
        !(p.cli === 'acp' && !p.chatOnly && ['plan', 'ask'].includes(selected.value)))
    )
      error(400, 'Choose a mode for this chat.');
    choice.mode = selected.value;
  }
  if (!settings && override === undefined) return choice;
  const pick = validChoice(p, override, context === 'worker');
  if (!pick || ((settings || context === 'worker') && pick.effort === 'persistent'))
    error(400, 'Check the model and reasoning level.');
  if (context === 'worker' && !pick.effort) pick.effort = workerEffort(p, pick);
  return { ...choice, override: pick };
}

// Snapshot a turn before accepting any files. A removed profile never falls back to a
// different sign-in. Model preferences apply only to chat, never to background work.
export async function chatAgent(chat: string | { profile?: string }) {
  const mem = await memory();
  const access = await mem.getSetting<AccessChoice>('access');
  if (!access?.agent || (access.privateMode && !isLocalProvider(access.agent.cli))) return;
  const primary = access.agent;
  const pick =
    typeof chat === 'string'
      ? await mem.getSetting<ChatChoice>(chatChoiceKey(chat))
      : chat.profile
        ? { profile: chat.profile }
        : null;
  const selected = await resolveAgent(primary, pick);
  if (access.privateMode && !isLocalProvider(selected.agent.cli)) return;
  return selected;
}

async function resolveAgent(primary: AgentChoice, pick: ChatChoice | null | undefined) {
  const agent =
    !pick || pick.profile === idOf(primary)
      ? primary
      : (await profiles(primary)).find((p) => p.id === pick.profile)?.agent;
  if (!agent) error(409, 'Choose another AI for this chat.');
  return { primary, agent, pick };
}

export async function chatTarget(chat: string) {
  const selectedAgent = await chatAgent(chat);
  if (!selectedAgent) return;
  return targetFor(selectedAgent);
}

// Check a prospective worker against the same provider settings before it owns a chat.
export async function workerTarget(primary: AgentChoice, pick: ChatChoice) {
  return targetFor(await resolveAgent(primary, pick));
}

async function targetFor({ primary, agent, pick }: Awaited<ReturnType<typeof resolveAgent>>) {
  const p = await details(agent, '');
  const selected = validChoice(p, pick?.override ?? p.saved, true);
  if (!selected)
    error(
      409,
      'Uuli couldn’t validate the saved model or reasoning level. Check your choice before sending.'
    );
  const model = selected.model || p.inherited.model;
  // Preserve a provider's automatic selection. Only carry a model-specific effort
  // over to a different model when the user chose it there.
  const effort =
    selected.effort ||
    (selected.model && selected.model !== p.inherited.model
      ? reasoningOf(p, selected)
      : p.inherited.effort);
  return {
    primary,
    agent,
    ...(pick?.mode ? { mode: pick.mode, autoProject: pick.autoProject } : {}),
    model: (agent.cli === 'acp' ? selected.model : model) || undefined,
    effort: (agent.cli === 'acp' ? selected.effort : effort) || undefined
  };
}
export type ChatTarget = Awaited<ReturnType<typeof chatTarget>>;

// Agent setup uses an explicit connected profile without creating a chat or changing defaults.
export async function agentProfile(profileId: string): Promise<AgentChoice> {
  const access = await (await memory()).getSetting<AccessChoice>('access');
  if (
    !access?.agent ||
    access.aiReadsText === false ||
    (access.privateMode && !isLocalProvider(access.agent.cli))
  )
    error(403, 'Check your AI privacy settings.');
  const agent = (await profiles(access.agent)).find((p) => p.id === profileId)?.agent;
  if (
    !agent ||
    (access.privateMode && !isLocalProvider(agent.cli)) ||
    providerHealth(agent)?.issue === 'sign-in'
  )
    error(409, 'Choose a connected profile.');
  return agent;
}
