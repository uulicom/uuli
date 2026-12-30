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

export interface AcpRefreshFile {
  /** Path relative to HOME of one user-owned OAuth credential file. */
  readonly path: string;
  /** Narrow POSIX ERE sibling filename pattern in the same folder for atomic rename or SQLite sidecars. */
  readonly siblingPattern?: string;
}

export interface AcpPresetManifest extends AcpPresetUiMeta {
  readonly category: AcpAgentCategory;
  readonly args: (os: NodeJS.Platform) => readonly string[];
  readonly loginPaths: (os: NodeJS.Platform) => readonly string[];
  readonly refreshPaths: (os: NodeJS.Platform) => readonly AcpRefreshFile[];
}

const serverConfig: Record<
  AcpPresetId,
  {
    category: AcpAgentCategory;
    args: (os: NodeJS.Platform) => readonly string[];
    loginPaths: (os: NodeJS.Platform) => readonly string[];
    refreshPaths: (os: NodeJS.Platform) => readonly AcpRefreshFile[];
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
    loginPaths: () => ['.gemini/antigravity-cli'],
    refreshPaths: () => []
  },
  opencode: {
    category: 'acp-opencode',
    args: () => ['acp'],
    loginPaths: () => ['.config/opencode'],
    refreshPaths: () => [
      { path: '.local/share/opencode/auth.json', siblingPattern: '/\\.?auth\\.json\\.[^/]+$' }
    ]
  },
  'cursor-agent': {
    category: 'acp-cursor',
    args: () => ['acp'],
    loginPaths: () => ['.cursor/cli-config.json', '.config/cursor'],
    refreshPaths: () => []
  },
  gemini: {
    category: 'acp-gemini',
    args: () => ['--acp'],
    loginPaths: () => ['.gemini/google_accounts.json'],
    refreshPaths: () => [
      { path: '.gemini/oauth_creds.json', siblingPattern: '/\\.?oauth_creds\\.json\\.[^/]+$' }
    ]
  },
  'kiro-cli': {
    category: 'acp-kiro',
    args: (os) => (os === 'darwin' ? kiroMacArgs : ['acp']),
    loginPaths: (os) => (os === 'linux' ? ['.local/share/kiro-cli'] : []),
    refreshPaths: (os) =>
      os === 'darwin'
        ? [
            {
              path: 'Library/Application Support/kiro-cli/data.sqlite3',
              siblingPattern: '/data\\.sqlite3-(journal|wal|shm)$'
            }
          ]
        : os === 'linux'
          ? [
              {
                path: '.local/share/kiro-cli/data.sqlite3',
                siblingPattern: '/data\\.sqlite3-(journal|wal|shm)$'
              }
            ]
          : []
  },
  muse: {
    category: 'acp-muse',
    args: () => museArgs,
    loginPaths: () => [],
    refreshPaths: () => [
      { path: '.config/muse/auth.json', siblingPattern: '/\\.?auth\\.json\\.[^/]+$' }
    ]
  },
  pi: {
    category: 'acp-pi',
    args: () => ['acp'],
    loginPaths: () => ['.pi/agent/models.json'],
    refreshPaths: () => [
      { path: '.pi/agent/auth.json', siblingPattern: '/\\.?auth\\.json\\.[^/]+$' }
    ]
  },
  goose: {
    category: 'acp-goose',
    args: () => ['acp'],
    loginPaths: () => ['.config/goose'],
    refreshPaths: () => []
  },
  'codex-acp': {
    category: 'acp-codex',
    args: () => [],
    loginPaths: () => [],
    refreshPaths: () => [
      {
        path: '.codex/auth.json',
        siblingPattern: '/(\\.auth-[^/]+|\\.?auth\\.json\\.[^/]+)$'
      }
    ]
  },
  'claude-agent-acp': {
    category: 'acp-claude',
    args: () => [],
    loginPaths: () => [],
    refreshPaths: () => [
      {
        path: '.claude/.credentials.json',
        siblingPattern: '/\\.credentials\\.json\\.[^/]+$'
      }
    ]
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

export function presetRefreshPaths(id?: string, os = process.platform): readonly AcpRefreshFile[] {
  return presetById(id)?.refreshPaths(os) ?? [];
}
