import type { AgentChoice, AccessChoice } from '@uuli/contract';
import { memory } from '@uuli/memory';
import { defaultProfileDir } from '@uuli/funnel';
import { readHome, NO_HOME } from '../homes.ts';
import { profileId, sharingSignal } from '../mcp-grants.ts';
import { modelId, effortId, modelLabel, type ModelOption } from '../../chats/models.ts';
import { providerHealth } from './health.ts';

export const ttl = 300_000;
export const catalogKey = (agent: AgentChoice) =>
  'provider-models:' +
  profileId({
    cli: agent.cli,
    profileDir: agent.profileDir ?? defaultProfileDir(readHome() ?? NO_HOME, agent.cli)
  });
export type Catalog = {
  models: ModelOption[];
  current?: string;
  wires?: [string, string, string][];
};
type Snapshot = Catalog & { at: number };
const row = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
export function nativeModels(cli: 'claude' | 'codex', input: unknown): Catalog {
  const models: ModelOption[] = [];
  let current = '';
  if (Array.isArray(input))
    for (const value of input.slice(0, 200)) {
      const m = row(value);
      if (m.hidden === true || m.isHidden === true) continue;
      const claude = cli === 'claude';
      const raw = claude
        ? m.supportsEffort === false
          ? []
          : m.supportedEffortLevels
        : m.supportedReasoningEfforts;
      const efforts = [
        ...new Set(
          (Array.isArray(raw) ? raw.slice(0, 32) : [])
            .map((v) => effortId(typeof v === 'string' ? v : row(v).reasoningEffort))
            .filter((v) => v && (!claude || ['low', 'medium', 'high', 'xhigh', 'max'].includes(v)))
        )
      ];
      const d = effortId(claude ? m.defaultEffort : m.defaultReasoningEffort);
      const defaultEffort =
        d === 'persistent'
          ? efforts.includes('medium')
            ? 'medium'
            : (efforts.find((e) => e !== 'persistent') ?? '')
          : efforts.includes(d)
            ? d
            : '';
      const primary = modelId(claude ? m.value : (m.model ?? m.id));
      const resolved = claude ? modelId(m.resolvedModel) : '';
      if (m.isDefault === true || (claude && m.value === '')) current = primary || resolved;
      for (const id of [primary, resolved]) {
        if (!id || models.length >= 100 || models.some((x) => x.id === id)) continue;
        const label = modelLabel(m.displayName);
        models.push({ id, ...(label && id === primary ? { label } : {}), efforts, defaultEffort });
      }
    }
  return { models, current: models.some((m) => m.id === current) ? current : '' };
}

export async function snapshot(agent: AgentChoice) {
  const saved = await (await memory()).getSetting<Snapshot>(catalogKey(agent));
  if (
    saved &&
    Array.isArray(saved.models) &&
    saved.models.length &&
    saved.models.every(
      (m) => m && modelId(m.id) && Array.isArray(m.efforts) && m.efforts.every((e) => effortId(e))
    )
  )
    return saved;
}

export async function rememberModels(agent: AgentChoice, data: Catalog) {
  if (!data.models.length) return;
  await (await memory()).setSetting(catalogKey(agent), { ...data, at: Date.now() });
}

// A discovery launch gets no prompt, tools, workspace or chat permissions.
export async function metadata<T>(
  agent: AgentChoice,
  read: (signal: AbortSignal) => Promise<T | undefined>
) {
  const signal = AbortSignal.any([sharingSignal(), AbortSignal.timeout(12000)]);
  const mem = await memory();
  const permitted = async () => {
    const access = await mem.getSetting<AccessChoice>('access');
    return (
      !!access?.agent &&
      !access.privateMode &&
      !signal.aborted &&
      providerHealth(agent)?.issue !== 'sign-in'
    );
  };
  if (!(await permitted())) return;
  const [{ openGate }, { recorded }] = await Promise.all([
    import('../gate/index.ts'),
    import('./ledger.ts')
  ]);
  const gate = await openGate('provider-models');
  const result = await recorded(
    {
      gate,
      to: agent.cli,
      profile: agent.cli === 'acp' ? (agent.profileDir ?? null) : null,
      model: null,
      tools: false,
      bytes: 0,
      pieces: 0
    },
    async () => {
      const data = (await permitted()) ? await read(signal) : undefined;
      return { ok: !!data, tokens: null, data };
    }
  );
  if (result.ledgerId && (await permitted())) return result.out.data;
}

const pending = new Map<string, Promise<boolean>>();
export function refreshOnce(agent: AgentChoice, load: () => Promise<boolean>) {
  const key = catalogKey(agent);
  const existing = pending.get(key);
  if (existing) return existing;
  const result = load()
    .catch(() => false)
    .finally(() => pending.delete(key));
  pending.set(key, result);
  return result;
}
