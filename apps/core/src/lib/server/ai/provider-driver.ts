import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parse } from 'smol-toml';
import type { AgentChoice, AgentCli } from '@uuli/contract';
import { defaultProfileDir } from '@uuli/funnel';
import { defaultEfforts, type ModelOption, type ModelChoice } from '../../chats/models.ts';
import { providers, type ProviderCapabilities } from '../../chats/providers.ts';
import { ownProfileDir } from '../agent-env.ts';
import { readHome, NO_HOME } from '../homes.ts';
import { listAgyModels, normalizeAgyChoice } from './antigravity.ts';
import { discoverLmStudioOptions } from './lmstudio.ts';
import { discoverOllamaOptions } from './ollama.ts';

export interface ProviderDriver extends ProviderCapabilities {
  discoverModels(
    profile: Omit<AgentChoice, 'cli'>
  ): Promise<{ models: ModelOption[]; inherited: ModelChoice }>;
}

const efforts = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'];
const level = (v: unknown) => (typeof v === 'string' && efforts.includes(v) ? v : '');
const modelName = (v: unknown) =>
  typeof v === 'string' && /^[a-z0-9][a-z0-9._:/+-]{0,119}(?:\[1m\])?$/i.test(v) ? v : '';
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
    add: (name: unknown, levels: unknown[], fallback?: unknown) => void
  ): void;
}

function driver(cli: AgentCli, discovery: Discovery): ProviderDriver {
  return {
    ...providers[cli],
    async discoverModels(profile) {
      const dir = profile.profileDir ?? defaultProfileDir(readHome() ?? NO_HOME, cli);
      const models: ModelOption[] = [];
      function add(name: unknown, levels: unknown[], fallback?: unknown, label?: string) {
        const id = modelName(name);
        if (!id || models.some((m) => m.id === id) || models.length >= 100) return;
        const supported = [...new Set(levels.map(level).filter(Boolean))];
        const option: ModelOption = {
          id,
          ...(label ? { label } : {}),
          efforts: supported,
          defaultEffort: supported.includes(level(fallback)) ? level(fallback) : ''
        };
        if (cli === 'codex' && fallback === 'persistent')
          option.defaultEffort = standardEffort(option);
        models.push(option);
      }

      const owned = ownProfileDir(dir);
      const config = owned ? await read(dir, discovery.file) : {};
      const defaults = discovery.defaults(config);
      let model = modelName(profile.model) || modelName(config.model) || modelName(defaults.model);
      const configured = level(defaults.effort);
      const cache =
        owned && discovery.file === 'config.toml'
          ? (await read(dir, 'models_cache.json')).models
          : undefined;
      discovery.options(model, cache, add);
      if (model) add(model, configured ? [configured] : []);
      if (cli === 'grok' && !model && models.length) model = models[0].id;
      const current = models.find((m) => m.id === model);
      let effort = current && !current.efforts.includes(configured) ? '' : configured;
      if (cli === 'grok' && !effort) effort = current?.defaultEffort ?? '';
      if (cli === 'codex' && configured === 'persistent')
        effort = current?.defaultEffort || standardEffort(current);
      return { models, inherited: { model, effort } };
    }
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
    options(model, _cache, add) {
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
            m.default_reasoning_level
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
          ['low', 'medium', 'high', 'xhigh'].filter((value) => levels.includes(value)),
          m.reasoning_effort ?? options.find((x) => x.default === true)?.value
        );
      }
    }
  }),
  agy: {
    ...providers.agy,
    async discoverModels(profile) {
      const dir = profile.profileDir ?? defaultProfileDir(readHome() ?? NO_HOME, 'agy');
      const owned = ownProfileDir(dir);
      const config = owned ? await read(dir, 'settings.json') : {};
      const rawModel = modelName(profile.model) || modelName(config.model);
      const rawEffort = level(config.effort ?? config.reasoningEffort);
      const listed = await listAgyModels();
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
      const effort =
        current && configured && current.efforts.includes(configured)
          ? configured
          : (current?.defaultEffort ?? '');
      return { models, inherited: { model: effectiveModel, effort } };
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
      const models = await discoverLmStudioOptions();
      const model = modelName(profile.model) || models[0]?.id || '';
      return { models, inherited: { model, effort: '' } };
    }
  },
  ollama: {
    ...providers.ollama,
    async discoverModels(profile) {
      const models = await discoverOllamaOptions();
      const chosen = modelName(profile.model);
      const fallback = models[0]?.id ?? '';
      const model = chosen || fallback;
      if (model && !models.some((m) => m.id === model) && models.length < 100) {
        models.push({ id: model, efforts: [], defaultEffort: '' });
      }
      return { models, inherited: { model, effort: '' } };
    }
  }
} satisfies Record<AgentCli, ProviderDriver>;
