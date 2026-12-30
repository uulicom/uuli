// Single declarative registry of known ACP agent presets, support tiers,
// launch arguments, allowlisted login paths and UI hints.
import type { Fields } from '../../diagnostic-events.ts';
import type { IconName } from '../../../ui/Icon.svelte';
import { museArgs } from './muse.ts';

// Kiro 3 defaults to a separately launched runtime. V2 speaks ACP in the
// reviewed executable, without allowing any child programs in the sandbox.
export const kiroMacArgs = ['acp', '--agent-engine', 'v2'] as const;

export type AcpPresetTier = 'verified' | 'community' | 'experimental';
export type AcpAgentCategory = Fields<'acp.failure'>['agent'];

export interface AcpPresetManifest {
  readonly id:
    | 'agy'
    | 'opencode'
    | 'cursor-agent'
    | 'gemini'
    | 'kiro-cli'
    | 'muse'
    | 'pi'
    | 'goose'
    | 'codex-acp'
    | 'claude-agent-acp';
  readonly label: string;
  readonly category: AcpAgentCategory;
  readonly tier: AcpPresetTier;
  readonly icon: IconName;
  readonly signInCommand?: string;
  readonly args: (os: NodeJS.Platform) => readonly string[];
  readonly loginPaths: (os: NodeJS.Platform) => readonly string[];
}

export const ACP_PRESETS: readonly AcpPresetManifest[] = [
  {
    id: 'agy',
    label: 'Antigravity',
    category: 'acp-agy',
    tier: 'verified',
    icon: 'rocket',
    signInCommand: 'agy auth login',
    args: () => [
      'acp',
      '--stdio',
      '--process-per-session',
      '--disable-telemetry',
      '--include-default-customizations=false',
      '--sandbox'
    ],
    loginPaths: () => ['.gemini/antigravity-cli']
  },
  {
    id: 'opencode',
    label: 'OpenCode',
    category: 'acp-opencode',
    tier: 'verified',
    icon: 'code',
    signInCommand: 'opencode auth login',
    args: () => ['acp'],
    loginPaths: () => ['.config/opencode', '.local/share/opencode/auth.json']
  },
  {
    id: 'cursor-agent',
    label: 'Cursor',
    category: 'acp-cursor',
    tier: 'verified',
    icon: 'box',
    signInCommand: 'cursor-agent login',
    args: () => ['acp'],
    loginPaths: () => ['.cursor/cli-config.json', '.config/cursor']
  },
  {
    id: 'gemini',
    label: 'Gemini CLI',
    category: 'acp-gemini',
    tier: 'verified',
    icon: 'sparkle',
    signInCommand: 'gemini',
    args: () => ['--acp'],
    loginPaths: () => ['.gemini/oauth_creds.json', '.gemini/google_accounts.json']
  },
  {
    id: 'kiro-cli',
    label: 'Kiro',
    category: 'acp-kiro',
    tier: 'verified',
    icon: 'terminal',
    signInCommand: 'kiro-cli login',
    args: (os) => (os === 'darwin' ? kiroMacArgs : ['acp']),
    loginPaths: (os) => (os === 'linux' ? ['.local/share/kiro-cli'] : [])
  },
  {
    id: 'muse',
    label: 'Muse Code',
    category: 'acp-muse',
    tier: 'verified',
    icon: 'infinity',
    signInCommand: 'muse login',
    args: () => museArgs,
    loginPaths: () => []
  },
  {
    id: 'pi',
    label: 'Pi',
    category: 'acp-pi',
    tier: 'verified',
    icon: 'command',
    signInCommand: 'pi auth login',
    args: () => ['acp'],
    loginPaths: () => ['.pi/agent/auth.json', '.pi/agent/models.json']
  },
  {
    id: 'goose',
    label: 'Goose',
    category: 'acp-goose',
    tier: 'community',
    icon: 'terminal',
    signInCommand: 'goose configure',
    args: () => ['acp'],
    loginPaths: () => ['.config/goose']
  },
  {
    id: 'codex-acp',
    label: 'Codex ACP',
    category: 'acp-codex',
    tier: 'community',
    icon: 'code',
    signInCommand: 'codex login',
    args: () => [],
    loginPaths: () => ['.codex/auth.json']
  },
  {
    id: 'claude-agent-acp',
    label: 'Claude ACP',
    category: 'acp-claude',
    tier: 'community',
    icon: 'sparkle',
    signInCommand: 'claude login',
    args: () => [],
    loginPaths: () => ['.claude/.credentials.json']
  }
] as const;

export type AcpPresetId = AcpPresetManifest['id'];
export const ACP_PRESET_IDS = ACP_PRESETS.map((p) => p.id) as [AcpPresetId, ...AcpPresetId[]];

const byId = new Map<string, AcpPresetManifest>(ACP_PRESETS.map((p) => [p.id, p]));

export function presetById(id?: string): AcpPresetManifest | undefined {
  return id ? byId.get(id) : undefined;
}

export function presetCategory(id?: string): AcpAgentCategory {
  return presetById(id)?.category ?? 'acp-other';
}

export function presetTier(id?: string): AcpPresetTier | undefined {
  return presetById(id)?.tier;
}

export function presetLoginPaths(id?: string, os = process.platform): readonly string[] {
  return presetById(id)?.loginPaths(os) ?? [];
}

export function presetSignInCommand(id?: string): string | null {
  return presetById(id)?.signInCommand ?? null;
}

export function presetIcon(id?: string): IconName {
  return presetById(id)?.icon ?? 'plug';
}
