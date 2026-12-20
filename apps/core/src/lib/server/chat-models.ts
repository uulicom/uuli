import { clearPlan, planUsage } from './ai/plan-usage.ts';
import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parse } from 'smol-toml';
import { error } from '@sveltejs/kit';
import { detectAgents } from '@uuli/funnel';
import type { AccessChoice, AgentChoice } from '@uuli/contract';
import { memory } from '@uuli/memory';
import { providerHealth } from './ai/health.ts';
import { pageAccess } from './live/page-access.ts';
import { profileId, grants } from './mcp-grants.ts';
import { ownProfileDir, grokProfile } from './agent-env.ts';
import { readHome, NO_HOME, desktopDev } from './homes.ts';
import {
  modes,
  supportsAuto,
  defaultEfforts,
  modelOf,
  reasoningOf,
  type ChatChoice,
  type ChatProfile,
  type ModelOption,
  type ModelChoice
} from '../chats/models.ts';

const efforts = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'];
const level = (v: unknown) => (typeof v === 'string' && efforts.includes(v) ? v : '');
const modelName = (v: unknown) =>
  typeof v === 'string' && /^[a-z0-9][a-z0-9._:/+-]{0,119}(?:\[1m\])?$/i.test(v) ? v : '';
const object = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const list = (v: unknown) => (Array.isArray(v) ? v.map(object) : []);
const empty = { model: '', effort: '' };

// Read only bounded regular files in a detected, owned profile. Never send raw settings or
// model cache entries (which can contain credentials and instructions) to the browser.
async function read(dir: string, file: string) {
  try {
    const path = join(dir, file);
    const stat = await lstat(path);
    if (!stat.isFile() || stat.size > 4 * 1024 * 1024) return {};
    const raw = await readFile(path, 'utf8');
    return object(file.endsWith('.toml') ? parse(raw) : JSON.parse(raw));
  } catch {
    return {};
  }
}

function standardEffort(model?: ModelOption) {
  const levels = model ? defaultEfforts(model) : [];
  return levels.includes('medium') ? 'medium' : (levels[0] ?? 'medium');
}

export async function modelOptions(agent: AgentChoice) {
  const { cli } = agent;
  const dir = agent.profileDir ?? join(readHome() ?? NO_HOME, '.' + cli);
  const models: ModelOption[] = [];
  function add(name: unknown, levels: unknown[], fallback?: unknown) {
    const id = modelName(name);
    if (!id || models.some((m) => m.id === id) || models.length >= 100) return;
    const supported = [...new Set(levels.map(level).filter(Boolean))];
    const option = {
      id,
      efforts: supported,
      defaultEffort: supported.includes(level(fallback)) ? level(fallback) : ''
    };
    if (cli === 'codex' && fallback === 'persistent') option.defaultEffort = standardEffort(option);
    models.push(option);
  }
  const owned = ownProfileDir(dir);
  const config: Record<string, unknown> = owned
    ? await read(dir, cli === 'claude' ? 'settings.json' : 'config.toml')
    : {};
  const env = object(config.env);
  const model =
    modelName(agent.model) ||
    modelName(config.model) ||
    (cli === 'claude' ? modelName(env.ANTHROPIC_MODEL) : '');
  const configured = level(
    cli === 'claude'
      ? (config.effortLevel ?? env.CLAUDE_CODE_EFFORT_LEVEL)
      : cli === 'codex'
        ? config.model_reasoning_effort
        : config.reasoning_effort
  );
  if (cli === 'claude') {
    for (const alias of ['fable', 'opus', 'sonnet', 'haiku', model]) {
      add(
        alias,
        /haiku/i.test(alias)
          ? []
          : /sonnet/i.test(alias)
            ? ['low', 'medium', 'high']
            : ['low', 'medium', 'high', 'xhigh', 'max']
      );
    }
  } else if (owned) {
    const cache = (await read(dir, 'models_cache.json')).models;
    if (cli === 'codex') {
      for (const m of list(cache))
        if (m.visibility === 'list')
          add(
            m.slug,
            list(m.supported_reasoning_levels).map((x) => x.effort),
            m.default_reasoning_level
          );
    } else {
      for (const value of Object.values(object(cache))) {
        const m = object(object(value).info);
        if (m.hidden === false)
          add(
            m.id,
            m.supports_reasoning_effort === true
              ? list(m.reasoning_efforts).map((x) => x.value)
              : [],
            m.reasoning_effort
          );
      }
    }
  }
  if (model) add(model, configured ? [configured] : []);
  const current = models.find((m) => m.id === model);
  let effort = current && !current.efforts.includes(configured) ? '' : configured;
  if (cli === 'codex' && configured === 'persistent')
    effort = current?.defaultEffort || standardEffort(current);
  return { models, inherited: { model, effort } };
}

export const chatChoiceKey = (chat: string) => 'chat-model:' + chat;
export const defaultsKey = (id: string) => 'chat-defaults:' + id;
export const idOf = (agent: AgentChoice) =>
  profileId({
    cli: agent.cli,
    profileDir: agent.profileDir ?? join(readHome() ?? NO_HOME, '.' + agent.cli)
  });

async function profiles(primary: AgentChoice) {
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
  return agents.flatMap((a) =>
    !a.path
      ? []
      : a.profiles.flatMap((p) => {
          if (!ownProfileDir(p.dir)) return [];
          const agent = { cli: a.cli, profileDir: p.dir };
          const id = idOf(agent);
          if (a.cli === 'grok' && !grokProfile(p.dir)) return [];
          if (
            id !== idOf(primary) &&
            !registered.has(desktopDev() ? 'dev-ai:' + a.cli + ':' + p.dir : id)
          )
            return [];
          return [{ id, label: p.label, agent: id === idOf(primary) ? primary : agent }];
        })
  );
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

export async function catalog(chat?: string) {
  const mem = await memory();
  const access = await mem.getSetting<AccessChoice>('access');
  if (!access?.agent || access.privateMode) return { profiles: [], primary: '', choice: null };
  return {
    primary: idOf(access.agent),
    profiles: await Promise.all(
      (await profiles(access.agent)).map(async (p) => {
        const profile = await details(p.agent, p.label);
        if (profile.signInId) clearPlan(p.agent);
        else if (chat) profile.usage = planUsage(p.agent);
        const scope = await pageAccess(profile.id, chat);
        if (scope) profile.pageAccess = scope;
        return profile;
      })
    ),
    choice: chat ? await mem.getSetting<ChatChoice>(chatChoiceKey(chat)) : null
  };
}

export function validChoice(p: ChatProfile, raw: unknown): ModelChoice | null {
  const { model, effort } = object(raw);
  if (typeof model !== 'string' || typeof effort !== 'string') return null;
  const m = modelOf(p, { model, effort });
  if ((model && !m) || (effort && !m?.efforts.includes(effort))) return null;
  return { model, effort };
}

export async function checkedChoice(
  raw: unknown,
  settings = false,
  inheritAuto = false
): Promise<ChatChoice> {
  const { profile, override, mode } = object(raw);
  const { profiles, primary } = await catalog();
  const p = profiles.find((p) => p.id === profile);
  if (!p || (settings && primary !== profile)) error(409, 'Check your AI profile in Settings.');
  const choice: ChatChoice = { profile: p.id };
  if (inheritAuto && mode === undefined && supportsAuto(p.cli)) choice.mode = 'auto';
  if (mode !== undefined) {
    const selected = modes.find((entry) => entry.value === mode);
    if (!selected || settings || !supportsAuto(p.cli)) error(400, 'Choose a mode for this chat.');
    choice.mode = selected.value;
  }
  if (!settings && override === undefined) return choice;
  const pick = validChoice(p, override);
  if (!pick || (settings && pick.effort === 'persistent'))
    error(400, 'Check the model and reasoning level.');
  return { ...choice, override: pick };
}

// Snapshot a turn before accepting any files. A removed profile never falls back to a
// different sign-in. Model preferences apply only to chat, never to background work.
export async function chatTarget(chat: string) {
  const mem = await memory();
  const access = await mem.getSetting<AccessChoice>('access');
  if (!access?.agent || access.privateMode) return;
  const primary = access.agent;
  const pick = await mem.getSetting<ChatChoice>(chatChoiceKey(chat));
  const agent =
    !pick || pick.profile === idOf(primary)
      ? primary
      : (await profiles(primary)).find((p) => p.id === pick.profile)?.agent;
  if (!agent) error(409, 'Choose another AI for this chat.');
  const p = await details(agent, '');
  const selected = validChoice(p, pick?.override ?? p.saved);
  if (!selected) error(409, 'Choose another model for this chat.');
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
    model: model || undefined,
    effort: effort || undefined
  };
}
export type ChatTarget = Awaited<ReturnType<typeof chatTarget>>;
