// Which ACP agent a request went to. The ledger keeps a preset id or 'custom' beside the
// connection's opaque id, never a name, a path or an account. Names are read here, on this
// computer, only to show them.
import { z } from 'zod';
import { memory } from '@uuli/memory';
import { AI_NAME } from '../../../chats/progress.ts';
import { ACP_PRESET_UI } from '../../../settings/acp-presets.ts';
import { ALL, INTEGRATION, UNKNOWN_ACP } from '../../../usage/report.ts';

/** Where a connection is kept in settings, before its id. */
export const ACP_PROFILE = 'acp-profile:';
const CUSTOM = 'custom';

const builtIn = new Set<string>(Object.values(AI_NAME));
// An agent can share its name with an AI Uuli also runs directly. Those are counted apart.
const presets = new Map<string, string>(
  ACP_PRESET_UI.map((p) => [p.id, builtIn.has(p.label) ? p.label + ' ACP' : p.label])
);
const taken = new Set(
  [...builtIn, ...presets.values(), ALL, 'All', UNKNOWN_ACP, INTEGRATION].map((name) =>
    name.toLowerCase()
  )
);

const connection = z.object({ preset: z.string().optional(), name: z.string() });

/** What the ledger keeps about the agent. Undefined when its connection cannot be read. */
export async function acpAgentOf(profile: string | null) {
  if (!profile) return;
  try {
    const saved = connection.safeParse(
      await (await memory()).getSetting<unknown>(ACP_PROFILE + profile)
    );
    if (!saved.success) return;
    const { preset } = saved.data;
    return preset && presets.has(preset) ? preset : CUSTOM;
  } catch {
    // Attribution never stops a request. The row then counts as unknown.
  }
}

export type AcpNames = (agent?: string | null, profile?: string | null) => string;

/**
 * One name for each agent. Every connection of a preset shares the preset's name. A custom agent
 * goes by its connection, so it stays apart after it is renamed or disconnected.
 */
export async function acpNames(): Promise<AcpNames> {
  const { rows } = await (
    await memory()
  ).db.query<{ id: string; name: string | null }>(
    `select substr(key, length($1) + 1) as id, value->>'name' as name
       from settings where starts_with(key, $1)`,
    [ACP_PROFILE]
  );
  const names = new Map(rows.map((r) => [r.id, r.name]));
  // Settings refuses a name already in use, but it cannot see a connection whose preset Uuli no
  // longer has. So two can share a name, and then both show their short id.
  const uses = new Map<string, number>();
  for (const { name } of rows)
    if (name) uses.set(name.toLowerCase(), (uses.get(name.toLowerCase()) ?? 0) + 1);
  return (agent, profile) => {
    if (agent == null) return UNKNOWN_ACP;
    const preset = presets.get(agent);
    if (preset) return preset;
    // A preset Uuli no longer has is a custom agent, as `acpAgentOf` records it now. Older rows
    // can still hold its id.
    if (!z.uuid().safeParse(profile).success) return UNKNOWN_ACP;
    const name = names.get(profile!);
    const short = profile!.slice(0, 8);
    if (!name) return 'ACP agent · ' + short;
    // A connection's own name cannot hold the dot, so this never matches another one.
    const lower = name.toLowerCase();
    return taken.has(lower) || uses.get(lower)! > 1 ? name + ' · ' + short : name;
  };
}
