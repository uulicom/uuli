import type { AccessChoice, AgentChoice, DetectedAgent } from '@uuli/contract';

/** The start screen's key for No AI: Uuli writes the reveal itself and nothing leaves. */
export const NO_AI = 'none';

/** The start screen's key for one login, "cli|profileDir"; the CLI's own folder is "". */
export const loginKey = (cli: string, dir: string | undefined) => `${cli}|${dir ?? ''}`;

type ProfileCard = {
  key: string;
  agent: { install?: boolean; installing?: string };
  setup?: string;
  issue?: { revision?: string };
};

/** One pass through all matching pages. Setup and browser sign-in require a separate click. */
export function connectionQueue<T extends ProfileCard>(
  matches: T[],
  connected: Record<string, boolean>
) {
  return matches.filter(
    ({ key, agent, setup, issue }) =>
      !issue && !connected[key] && !agent.install && !agent.installing && !setup
  );
}

/** A repeat run keeps the model saved for the selected login. */
export function pickedAgent(key: string, saved?: AgentChoice): AgentChoice | undefined {
  if (key === NO_AI) return undefined;
  if (saved && key === loginKey(saved.cli, saved.profileDir)) return saved;
  const at = key.indexOf('|');
  const cli = key.slice(0, at);
  const dir = key.slice(at + 1);
  if (
    cli !== 'claude' &&
    cli !== 'codex' &&
    cli !== 'grok' &&
    cli !== 'agy' &&
    cli !== 'ollama' &&
    cli !== 'lmstudio'
  )
    return undefined;
  return { cli, profileDir: dir || undefined };
}

/** The AIs the start screen offers: an app found on this computer with a login to pick. */
export const offeredAgents = <T extends Pick<DetectedAgent, 'profiles' | 'path'>>(agents: T[]) =>
  agents.filter((a) => a.path && a.profiles.length);

/**
 * The AI the start screen opens with: what they just picked, else what Settings holds, None
 * included. Only a first run starts on the first AI found, so Run again never hands the summary
 * to an AI they turned off. A gone login keeps its key, so nothing shows as picked.
 */
export function preselectAgent({
  saved,
  resume,
  agents
}: {
  saved: AccessChoice | null;
  resume: AccessChoice | null;
  agents: DetectedAgent[];
}): string {
  const made = resume ?? saved;
  if (made) return made.agent ? loginKey(made.agent.cli, made.agent.profileDir) : NO_AI;
  const first = offeredAgents(agents)[0];
  return first ? loginKey(first.cli, first.profiles[0].dir) : NO_AI;
}

/** Keep enough of the parent path to distinguish profiles with the same folder name. */
export function profileName(dir: string, folders: string[]) {
  if (!dir) return 'Default profile';
  const parts = dir.split(/[\\/]/).filter(Boolean);
  for (let n = 1; n < parts.length; n++) {
    const suffix = parts.slice(-n).join('/');
    if (
      !folders.some(
        (other) =>
          other !== dir && other.split(/[\\/]/).filter(Boolean).slice(-n).join('/') === suffix
      )
    )
      return suffix;
  }
  return dir;
}
