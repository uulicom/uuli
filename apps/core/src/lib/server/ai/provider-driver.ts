import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parse } from 'smol-toml';
import type { AgentChoice, AgentCli } from '@uuli/contract';
import { defaultProfileDir } from '@uuli/funnel';
import { rememberModels, snapshot, ttl } from './model-catalog.ts';
import {
  modelId as modelName,
  effortId as level,
  modelLabel,
  defaultEfforts,
  type ModelOption,
  type ModelChoice
} from '../../chats/models.ts';
import { providers, type ProviderCapabilities } from '../../chats/providers.ts';
import { ownProfileDir } from '../agent-env.ts';
import { readHome, NO_HOME } from '../homes.ts';
import { agyStatus, listAgyModels, normalizeAgyChoice } from './antigravity.ts';
import { discoverLmStudioOptions } from './lmstudio.ts';
import { discoverOllamaOptions } from './ollama.ts';

export interface ProviderDriver extends ProviderCapabilities {
  discoverModels(
    profile: Omit<AgentChoice, 'cli'>,
    fresh?: boolean
  ): Promise<{
    models: ModelOption[];
    inherited: ModelChoice;
    discovery?: import('../../chats/models.ts').ChatProfile['discovery'];
  }>;
}

// Hidden IDs stay on the server even when other model IDs can be entered explicitly.
const hidden = new WeakMap<ModelOption[], Set<string>>();
export const hiddenModel = (models: ModelOption[], id: string) => hidden.get(models)?.has(id);
const efforts = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'];
const object = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const list = (v: unknown) => (Array.isArray(v) ? v.map(object) : []);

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

interface Discovery {
  file: 'settings.json' | 'config.toml';
  defaults(config: Record<string, unknown>): { model?: unknown; effort: unknown };
  options(
    model: string,
    cache: unknown,
    add: (name: unknown, levels: unknown[], fallback?: unknown, label?: string) => void
  ): void;
}

function driver(cli: AgentCli, source: Discovery): ProviderDriver {
  return {
    ...providers[cli],
    async discoverModels(profile) {
      const dir = profile.profileDir ?? defaultProfileDir(readHome() ?? NO_HOME, cli);
      const models: ModelOption[] = [];
      function add(name: unknown, levels: unknown[], fallback?: unknown, label?: string) {
        const id = modelName(name);
        if (!id || models.some((m) => m.id === id) || models.length >= 100) return;
        const supported = [
          ...new Set(levels.map(level).filter((v) => v && (cli === 'codex' || v !== 'persistent')))
        ].slice(0, 32);
        const option: ModelOption = {
          id,
          ...(modelLabel(label) ? { label: modelLabel(label) } : {}),
          efforts: supported,
          defaultEffort: supported.includes(level(fallback)) ? level(fallback) : ''
        };
        if (cli === 'codex' && fallback === 'persistent')
          option.defaultEffort = standardEffort(option);
        models.push(option);
      }

      const owned = ownProfileDir(dir);
      const config = owned ? await read(dir, source.file) : {};
      const defaults = source.defaults(config);
      let model = modelName(profile.model) || modelName(config.model) || modelName(defaults.model);
      const requested = level(defaults.effort);
      const configured = cli !== 'codex' && requested === 'persistent' ? '' : requested;
      const cache =
        owned && source.file === 'config.toml'
          ? (await read(dir, 'models_cache.json')).models
          : undefined;
      if (cli === 'codex')
        hidden.set(
          models,
          new Set(
            list(cache)
              .filter((m) => m.visibility === 'hide')
              .map((m) => modelName(m.slug))
              .filter(Boolean)
          )
        );
      const agent = { ...profile, cli };
      const prior = await snapshot(agent).catch(() => undefined);
      let discovery: 'cached' | 'fallback' | undefined;
      const modified =
        cli === 'codex' && cache
          ? await lstat(join(dir, 'models_cache.json'))
              .then((stat) => stat.mtimeMs)
              .catch(() => 0)
          : 0;
      if (prior && cli !== 'grok' && modified <= prior.at) {
        for (const m of prior.models) add(m.id, m.efforts, m.defaultEffort, m.label);
        model ||= modelName(prior.current);
        if (Date.now() - prior.at > ttl) discovery = 'cached';
      } else {
        source.options(model, cache, add);
        if (cli === 'claude') discovery = 'fallback';
        else if (models.length) {
          if (!prior || JSON.stringify(prior.models) !== JSON.stringify(models))
            await rememberModels(agent, { models }).catch(() => {});
        } else if (prior) {
          for (const m of prior.models) add(m.id, m.efforts, m.defaultEffort, m.label);
          discovery = 'cached';
        } else discovery = 'fallback';
      }
      if (model) add(model, configured ? [configured] : []);
      if (cli === 'grok' && !model && models.length) model = models[0].id;
      const current = models.find((m) => m.id === model);
      let effort = current && !current.efforts.includes(configured) ? '' : configured;
      if (!effort) effort = current?.defaultEffort ?? '';
      if (cli === 'codex' && configured === 'persistent')
        effort = current?.defaultEffort || standardEffort(current);
      return { models, inherited: { model, effort }, ...(discovery ? { discovery } : {}) };
    }
  };
}

async function localOptions(agent: AgentChoice, list: () => Promise<ModelOption[]>) {
  let discovery: 'offline' | 'empty' | undefined;
  let models: ModelOption[];
  try {
    models = (await list())
      .filter((m) => modelName(m.id))
      .slice(0, 100)
      .map((m) => ({ ...m, label: modelLabel(m.label) }));
    if (!models.length) discovery = 'empty';
    else {
      const prior = await snapshot(agent).catch(() => undefined);
      if (JSON.stringify(prior?.models) !== JSON.stringify(models))
        await rememberModels(agent, { models }).catch(() => {});
    }
  } catch {
    discovery = 'offline';
    models = (await snapshot(agent).catch(() => undefined))?.models ?? [];
  }
  return {
    models,
    inherited: { model: modelName(agent.model) || models[0]?.id || '', effort: '' },
    ...(discovery ? { discovery } : {})
  };
}

export const providerDrivers = {
  claude: driver('claude', {
    file: 'settings.json',
    defaults(config) {
      const env = object(config.env);
      return {
        model: env.ANTHROPIC_MODEL,
        effort: config.effortLevel ?? env.CLAUDE_CODE_EFFORT_LEVEL
      };
    },
    options(_model, _cache, add) {
      // Cold-start aliases only. An SDK list replaces this seed in full.
      for (const alias of ['fable', 'opus']) add(alias, ['low', 'medium', 'high', 'xhigh', 'max']);
      add('sonnet', ['low', 'medium', 'high']);
      add('haiku', []);
    }
  }),
  codex: driver('codex', {
    file: 'config.toml',
    defaults: (config) => ({ effort: config.model_reasoning_effort }),
    options(_model, cache, add) {
      for (const m of list(cache))
        if (m.visibility === 'list')
          add(
            m.slug,
            list(m.supported_reasoning_levels).map((x) => x.effort),
            m.default_reasoning_level,
            modelLabel(m.display_name)
          );
    }
  }),
  grok: driver('grok', {
    file: 'config.toml',
    defaults: (config) => ({ effort: config.reasoning_effort }),
    options(_model, cache, add) {
      for (const value of Object.values(object(cache))) {
        const m = object(object(value).info);
        if (m.hidden !== false) continue;
        const options = m.supports_reasoning_effort === true ? list(m.reasoning_efforts) : [];
        const levels = options.map((x) => x.value);
        add(
          m.id,
          [
            ...efforts.filter((value) => levels.includes(value)),
            ...levels.filter((v) => !efforts.includes(level(v)))
          ],
          m.reasoning_effort ?? options.find((x) => x.default === true)?.value,
          modelLabel(m.display_name ?? m.name)
        );
      }
    }
  }),
  agy: {
    ...providers.agy,
    async discoverModels(profile, fresh = false) {
      const dir = profile.profileDir ?? defaultProfileDir(readHome() ?? NO_HOME, 'agy');
      const owned = ownProfileDir(dir);
      const config = owned ? await read(dir, 'settings.json') : {};
      const rawModel = modelName(profile.model) || modelName(config.model);
      const requested = level(config.effort ?? config.reasoningEffort);
      const rawEffort = requested === 'persistent' ? '' : requested;
      const agent = { ...profile, cli: 'agy' as const };
      const listed = await listAgyModels(agent, fresh);
      const models: ModelOption[] = listed.map((m) => ({
        ...m,
        efforts: [...m.efforts]
      }));
      const { model, effort: configured } = normalizeAgyChoice(rawModel, rawEffort, models);
      if (model && !models.some((m) => m.id === model) && models.length < 100) {
        models.push({
          id: model,
          efforts: configured ? [configured] : [],
          defaultEffort: ''
        });
      }
      const effectiveModel = model || models[0]?.id || '';
      const current = models.find((m) => m.id === effectiveModel);
      const effort = configured || current?.defaultEffort || '';
      return { models, inherited: { model: effectiveModel, effort }, discovery: agyStatus(agent) };
    }
  },
  acp: {
    ...providers.acp,
    async discoverModels(profile) {
      const { acpModels } = await import('./acp/registry.ts');
      return acpModels(profile.profileDir);
    }
  },
  lmstudio: {
    ...providers.lmstudio,
    async discoverModels(profile) {
      return localOptions({ ...profile, cli: 'lmstudio' }, () => discoverLmStudioOptions(true));
    }
  },
  ollama: {
    ...providers.ollama,
    async discoverModels(profile, fresh = false) {
      return localOptions({ ...profile, cli: 'ollama' }, () => discoverOllamaOptions(fresh, true));
    }
  }
} satisfies Record<AgentCli, ProviderDriver>;
