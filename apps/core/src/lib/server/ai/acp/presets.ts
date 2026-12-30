// Server-side ACP preset launch manifests extending client-safe UI metadata.
import type { Fields } from '../../diagnostic-events.ts';
import {
  ACP_PRESET_UI,
  presetIcon,
  presetSignInCommand,
  presetTier,
  type AcpPresetId,
  type AcpPresetTier,
  type AcpPresetUiMeta
} from '../../../settings/acp-presets.ts';
import { museArgs } from './muse.ts';

export type { AcpPresetId, AcpPresetTier };
export { presetIcon, presetSignInCommand, presetTier };

// Kiro 3 defaults to a separately launched runtime. V2 speaks ACP in the
// reviewed executable, without allowing any child programs in the sandbox.
export const kiroMacArgs = ['acp', '--agent-engine', 'v2'] as const;

export type AcpAgentCategory = Fields<'acp.failure'>['agent'];

export interface AcpPresetManifest extends AcpPresetUiMeta {
  readonly category: AcpAgentCategory;
  readonly args: (os: NodeJS.Platform) => readonly string[];
  readonly loginPaths: (os: NodeJS.Platform) => readonly string[];
}

const serverConfig: Record<
  AcpPresetId,
  {
    category: AcpAgentCategory;
    args: (os: NodeJS.Platform) => readonly string[];
    loginPaths: (os: NodeJS.Platform) => readonly string[];
  }
> = {
  agy: {
    category: 'acp-agy',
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
  opencode: {
    category: 'acp-opencode',
    args: () => ['acp'],
    loginPaths: () => ['.config/opencode', '.local/share/opencode/auth.json']
  },
  'cursor-agent': {
    category: 'acp-cursor',
    args: () => ['acp'],
    loginPaths: () => ['.cursor/cli-config.json', '.config/cursor']
  },
  gemini: {
    category: 'acp-gemini',
    args: () => ['--acp'],
    loginPaths: () => ['.gemini/oauth_creds.json', '.gemini/google_accounts.json']
  },
  'kiro-cli': {
    category: 'acp-kiro',
    args: (os) => (os === 'darwin' ? kiroMacArgs : ['acp']),
    loginPaths: (os) => (os === 'linux' ? ['.local/share/kiro-cli'] : [])
  },
  muse: {
    category: 'acp-muse',
    args: () => museArgs,
    loginPaths: () => []
  },
  pi: {
    category: 'acp-pi',
    args: () => ['acp'],
    loginPaths: () => ['.pi/agent/auth.json', '.pi/agent/models.json']
  },
  goose: {
    category: 'acp-goose',
    args: () => ['acp'],
    loginPaths: () => ['.config/goose']
  },
  'codex-acp': {
    category: 'acp-codex',
    args: () => [],
    loginPaths: () => ['.codex/auth.json']
  },
  'claude-agent-acp': {
    category: 'acp-claude',
    args: () => [],
    loginPaths: () => ['.claude/.credentials.json']
  }
};

export const ACP_PRESETS: readonly AcpPresetManifest[] = ACP_PRESET_UI.map((meta) => ({
  ...meta,
  ...serverConfig[meta.id]
}));

export const ACP_PRESET_IDS = ACP_PRESETS.map((p) => p.id) as [AcpPresetId, ...AcpPresetId[]];

const byId = new Map<string, AcpPresetManifest>(ACP_PRESETS.map((p) => [p.id, p]));

export function presetById(id?: string): AcpPresetManifest | undefined {
  return id ? byId.get(id) : undefined;
}

export function presetCategory(id?: string): AcpAgentCategory {
  return presetById(id)?.category ?? 'acp-other';
}

export function presetLoginPaths(id?: string, os = process.platform): readonly string[] {
  return presetById(id)?.loginPaths(os) ?? [];
}
