// Finds the Claude Code, Codex, Grok Build, Antigravity, Ollama and LM Studio installations, their versions and profiles,
// and which account each profile is signed in to. Never reads a credential
// file; the CLIs answer for themselves. Never logs an account. In a sandbox the
// CLIs are found and their profiles listed, but never started (`runTool`).
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import type { AgentChoice, AgentCli, DetectedAgent } from '@uuli/contract';
import {
  delimiterOf,
  findTool,
  isSandboxed,
  os,
  pathDirs,
  type RunResult,
  type Tool
} from '@uuli/platform';
import { run } from './util/exec.ts';
import { exists, list } from './util/fs.ts';

const LABELS: Record<AgentCli, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  grok: 'Grok Build',
  agy: 'Antigravity',
  acp: 'ACP',
  ollama: 'Ollama',
  lmstudio: 'LM Studio'
};

/** Entries that mark a folder as a real profile. */
const PROFILE_MARKERS: Record<AgentCli, string[]> = {
  claude: ['settings.json', 'projects', '.claude.json'],
  codex: ['config.toml', 'sessions'],
  grok: ['auth.json', 'sessions'],
  acp: [],
  agy: ['settings.json', 'installation_id', 'conversations', 'brain'],
  lmstudio: ['models', 'bin', 'settings.json'],
  ollama: ['models', 'id_ed25519']
};

/** "2.1.328 (Claude Code)" or "codex-cli 0.167.0" gives the version number. */
export function parseVersion(text: string): string | null {
  return /(?<!\d)(\d+\.\d+\.\d+(?:[-.][0-9A-Za-z.]+)?)/.exec(text)?.[1] ?? null;
}

/** The folder's own name as a label: ".claude-work" gives "work". */
export function profileLabel(dir: string, cli: AgentCli, isDefault: boolean): string {
  if (isDefault) return cli === 'ollama' || cli === 'lmstudio' ? 'Local' : 'Default';
  const base = basename(dir);
  const name =
    cli === 'agy'
      ? base.replace(/^antigravity-cli[-_.]?/, '')
      : base.replace(/^\.(?:claude|codex|grok|ollama|lmstudio)[-_.]?/, '');
  return name || base;
}

/** Where the CLI keeps its login when its profile environment variable is not set. */
export function defaultProfileDir(home: string, cli: AgentCli): string {
  if (cli === 'agy') return join(home, '.gemini', 'antigravity-cli');
  return join(home, '.' + cli);
}

/**
 * A login's label, as Settings names it. A choice saved with no folder is the CLI's default login.
 * Server only; Settings gets it from `/api/sources`.
 */
export function profileLabelFor(agent: AgentChoice, home = homedir()): string {
  const defaultDir = defaultProfileDir(home, agent.cli);
  const dir = agent.profileDir ?? defaultDir;
  return profileLabel(dir, agent.cli, dir === defaultDir);
}

/** Every ~/.claude*, ~/.codex*, ~/.grok* or ~/.gemini/antigravity-cli* folder holding a known entry. */
export async function findProfiles(home: string, cli: AgentCli): Promise<string[]> {
  if (cli === 'acp') return [];
  if (cli === 'agy') {
    const gemini = join(home, '.gemini');
    const r = await list(gemini);
    if (!r.ok) return [];
    const out: string[] = [];
    for (const e of r.entries) {
      if (!e.isDirectory() || !/^antigravity-cli(?:$|[-_.])/.test(e.name)) continue;
      const dir = join(gemini, e.name);
      for (const marker of PROFILE_MARKERS.agy) {
        if (await exists(join(dir, marker))) {
          out.push(dir);
          break;
        }
      }
    }
    return out.sort();
  }
  const r = await list(home);
  if (!r.ok) return [];
  const prefix =
    cli === 'grok'
      ? /^\.grok(?:$|[-_.])/
      : cli === 'lmstudio'
        ? /^\.lmstudio$/
        : cli === 'ollama'
          ? /^\.ollama(?:$|[-_.])/
          : cli === 'claude'
            ? /^\.claude(?:$|[-_.])/
            : /^\.codex(?:$|[-_.])/;
  const out: string[] = [];
  for (const e of r.entries) {
    if (!e.isDirectory() || !prefix.test(e.name)) continue;
    const dir = join(home, e.name);
    for (const marker of PROFILE_MARKERS[cli]) {
      if (await exists(join(dir, marker))) {
        out.push(dir);
        break;
      }
    }
  }
  return out.sort();
}

/** The email in `claude auth status --json`, wherever the CLI puts it. */
export function emailFromStatus(json: string): string | null {
  try {
    const find = (v: unknown): string | null => {
      if (!v || typeof v !== 'object') return null;
      for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
        if (/email/i.test(k) && typeof val === 'string' && val.includes('@')) return val;
        const nested = find(val);
        if (nested) return nested;
      }
      return null;
    };
    return find(JSON.parse(json));
  } catch {
    return null;
  }
}

/** The sign-in method from `codex login status`, never the rest of the line. */
export function codexMethod(text: string): string | null {
  if (/not logged in/i.test(text)) return null;
  if (/chatgpt/i.test(text)) return 'ChatGPT';
  if (/api key/i.test(text)) return 'API key';
  return /logged in/i.test(text) ? 'signed in' : null;
}

/** The account email from `agy login --status`, or "signed in" when confirmed without an email. */
export function agyAccount(text: string, ok = true): string | null {
  if (/not (?:signed|logged) in/i.test(text)) return null;
  const match = /signed in as\s+([^\s()]+@[^\s()]+)/i.exec(text);
  if (match?.[1]) return match[1];
  return ok && /signed in/i.test(text) ? 'signed in' : null;
}

/**
 * Runs a found CLI, with any arguments its launcher needs (a Windows npm script). In a sandbox
 * nothing starts, as if the program were missing: asking a CLI its login may read the real Keychain.
 */
function runTool(
  bin: Tool,
  args: string[],
  opts: { env: NodeJS.ProcessEnv; timeoutMs: number }
): Promise<RunResult> {
  if (isSandboxed())
    return Promise.resolve({ ok: false, stdout: '', stderr: '', code: null, timedOut: false });
  return run(bin.file, [...bin.args, ...args], opts);
}

/**
 * The environment a CLI's login check runs in. Reading another home (an invented person's), it
 * answers for that home's profile, never for the login of whoever runs this copy.
 */
export function accountEnv(
  cli: AgentCli,
  dir: string,
  isDefault: boolean,
  path: string,
  home: string,
  base: NodeJS.ProcessEnv = process.env
): NodeJS.ProcessEnv {
  const elsewhere = home !== homedir();
  const env: NodeJS.ProcessEnv = { ...base, PATH: path, ...(elsewhere ? { HOME: home } : {}) };
  const key =
    cli === 'grok'
      ? 'GROK_HOME'
      : cli === 'claude'
        ? 'CLAUDE_CONFIG_DIR'
        : cli === 'codex'
          ? 'CODEX_HOME'
          : null;
  if (key) {
    if (isDefault && !elsewhere) delete env[key];
    else env[key] = dir;
  }
  return env;
}

async function account(
  cli: AgentCli,
  bin: Tool,
  dir: string,
  isDefault: boolean,
  path: string,
  home: string
): Promise<string | null> {
  if (cli === 'grok') return null;
  if (cli === 'ollama' || cli === 'lmstudio') return 'Local (127.0.0.1)';
  const env = accountEnv(cli, dir, isDefault, path, home);
  if (cli === 'claude') {
    const r = await runTool(bin, ['auth', 'status', '--json'], { env, timeoutMs: 15_000 });
    return emailFromStatus(r.stdout);
  }
  if (cli === 'agy') {
    const r = await runTool(bin, ['login', '--status'], { env, timeoutMs: 15_000 });
    return agyAccount(`${r.stdout}\n${r.stderr}`, r.ok);
  }
  const r = await runTool(bin, ['login', 'status'], { env, timeoutMs: 15_000 });
  return codexMethod(`${r.stdout}\n${r.stderr}`);
}

export async function detectAgents(
  opts: { home?: string; foldersOnly?: boolean } = {}
): Promise<DetectedAgent[]> {
  const home = opts.home ?? homedir();
  const dirsOnPath = await pathDirs(home);
  // The CLIs run with the folders they were found in, as this reader always gave them.
  const path = dirsOnPath.join(delimiterOf(os));
  const clis: AgentCli[] = ['claude', 'codex', 'agy', 'ollama', 'lmstudio'];
  if (os === 'darwin' || os === 'linux') clis.push('grok');
  const found = await Promise.all(
    clis.map(async (cli): Promise<DetectedAgent | null> => {
      const bin =
        cli === 'lmstudio'
          ? findTool('lms', [join(home, '.lmstudio', 'bin'), ...dirsOnPath])
          : findTool(cli, dirsOnPath);
      const defaultDir = defaultProfileDir(home, cli);
      const dirs = await findProfiles(home, cli);
      if (!bin && (cli === 'grok' || cli === 'agy' || cli === 'ollama' || dirs.length === 0))
        return null;
      const env = { ...process.env, PATH: path };
      // The welcome needs the folders only. Leave both apps asleep until the user connects.
      const probe = opts.foldersOnly || cli === 'lmstudio' ? null : bin;
      const versionOut = probe
        ? await runTool(probe, ['--version'], { env, timeoutMs: 10_000 })
        : null;
      const profileDirs = dirs.includes(defaultDir) ? dirs : [defaultDir, ...dirs];
      const profiles = await Promise.all(
        profileDirs.map(async (dir) => {
          const isDefault = dir === defaultDir;
          return {
            dir,
            label: profileLabelFor({ cli, profileDir: dir }, home),
            account: probe ? await account(cli, probe, dir, isDefault, path, home) : null
          };
        })
      );
      return {
        cli,
        label: LABELS[cli],
        version: versionOut?.ok ? parseVersion(`${versionOut.stdout}\n${versionOut.stderr}`) : null,
        // LM Studio serves HTTP even without the optional lms binary. In that case
        // the detected profile directory identifies the installation. Never execute it.
        path: bin ? (bin.args[0] ?? bin.file) : cli === 'lmstudio' ? defaultDir : null,
        profiles
      };
    })
  );
  return found.filter((a): a is DetectedAgent => a !== null);
}
