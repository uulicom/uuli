// Client-safe ACP preset metadata (tiers, icons and CLI sign-in hints) shared with Settings UI.
import type { IconName } from '#lib/ui/Icon.svelte';

export type AcpPresetId =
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

export type AcpPresetTier = 'verified' | 'community' | 'experimental';

export interface AcpPresetUiMeta {
  readonly id: AcpPresetId;
  readonly label: string;
  readonly tier: AcpPresetTier;
  readonly icon: IconName;
  readonly signInCommand?: string;
}

export const ACP_PRESET_UI: readonly AcpPresetUiMeta[] = [
  {
    id: 'agy',
    label: 'Antigravity',
    tier: 'verified',
    icon: 'rocket',
    signInCommand: 'agy auth login'
  },
  {
    id: 'opencode',
    label: 'OpenCode',
    tier: 'verified',
    icon: 'code',
    signInCommand: 'opencode auth login'
  },
  {
    id: 'cursor-agent',
    label: 'Cursor',
    tier: 'verified',
    icon: 'box',
    signInCommand: 'cursor-agent login'
  },
  { id: 'gemini', label: 'Gemini CLI', tier: 'verified', icon: 'sparkle', signInCommand: 'gemini' },
  {
    id: 'kiro-cli',
    label: 'Kiro',
    tier: 'verified',
    icon: 'terminal',
    signInCommand: 'kiro-cli login'
  },
  {
    id: 'muse',
    label: 'Muse Code',
    tier: 'verified',
    icon: 'infinity',
    signInCommand: 'muse login'
  },
  { id: 'pi', label: 'Pi', tier: 'verified', icon: 'command', signInCommand: 'pi auth login' },
  {
    id: 'goose',
    label: 'Goose',
    tier: 'community',
    icon: 'terminal',
    signInCommand: 'goose configure'
  },
  {
    id: 'codex-acp',
    label: 'Codex ACP',
    tier: 'community',
    icon: 'code',
    signInCommand: 'codex login'
  },
  {
    id: 'claude-agent-acp',
    label: 'Claude ACP',
    tier: 'community',
    icon: 'sparkle',
    signInCommand: 'claude login'
  }
] as const;

const uiById = new Map<string, AcpPresetUiMeta>(ACP_PRESET_UI.map((p) => [p.id, p]));

export function presetUiById(id?: string): AcpPresetUiMeta | undefined {
  return id ? uiById.get(id) : undefined;
}

export function presetTier(id?: string): AcpPresetTier | undefined {
  return presetUiById(id)?.tier;
}

export function presetSignInCommand(id?: string): string | null {
  return presetUiById(id)?.signInCommand ?? null;
}

export function presetIcon(id?: string): IconName {
  return presetUiById(id)?.icon ?? 'plug';
}
