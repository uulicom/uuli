// The environment an agent CLI runs in, for the profile the user picked. Setting
// CLAUDE_CONFIG_DIR (or CODEX_HOME) to the default folder reads as signed out (Claude Code keys its
// Keychain sign-in by the variable), so the default profile removes it; others set it.
import { readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import type { AgentChoice } from '@uuli/contract';
import { defaultProfileDir } from '@uuli/funnel';
import { NO_HOME, readHome } from './homes.ts';

/**
 * Whether `dir` may be an AI login's config folder (2026-12-10): a folder, after links are
 * followed, inside the home Uuli reads (`readHome`, where its logins are found), that this login
 * owns and no one else can write to. A copy that reads no home takes no folder. The folder decides which programs the AI app
 * starts (its MCP servers, its hooks), so a folder another account could write, such as one in
 * /Users/Shared, would let that account run code as this one.
 */
export function ownProfileDir(dir: string, home: string | null = readHome()): boolean {
  try {
    if (!home) return false;
    const real = realpathSync(dir);
    const root = realpathSync(home);
    if (real !== root && !real.startsWith(root + sep)) return false;
    const st = statSync(real);
    if (!st.isDirectory()) return false;
    // Windows has no owner or mode bits here; inside the home is what it can check.
    if (process.platform === 'win32') return true;
    return st.uid === process.getuid?.() && (st.mode & 0o022) === 0;
  } catch {
    return false;
  }
}

// Grok logins live directly under the selected home. A process-wide API key
// cannot represent two different accounts.
export function grokProfile(dir: string, home = readHome()) {
  return (
    !!home &&
    dirname(dir) === home &&
    /^\.grok(?:$|[-_.])/.test(basename(dir)) &&
    (!process.env.XAI_API_KEY || dir === join(home, '.grok')) &&
    ownProfileDir(dir, home)
  );
}

/** Thrown when an AI app would run from a config folder that is not this login's own. */
export class ForeignProfileError extends Error {
  constructor() {
    super('That AI config folder is not one of yours, so Uuli will not use it.');
  }
}

/**
 * The environment for `agent`'s CLI. Throws `ForeignProfileError` for a profile folder that is not
 * `ownProfileDir`. A saved pick is a detected login, so this stops only a request that named one.
 */
export function agentEnv(agent: AgentChoice, path: string): NodeJS.ProcessEnv {
  // An ACP registration is an opaque key. Never give its process other providers' keys.
  if (agent.cli === 'acp') {
    const { HOME, LANG, LC_ALL, TZ, USER, TMPDIR } = process.env;
    return { HOME, LANG, LC_ALL, TZ, USER, TMPDIR, ...windowsProfileEnv(process.env), PATH: path };
  }
  if (agent.profileDir && !ownProfileDir(agent.profileDir)) throw new ForeignProfileError();
  // Windows spells the variable `Path`; a second spelling beside PATH would leave the child
  // with two values and the tool lookup reading the old one.
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) if (k.toUpperCase() !== 'PATH') env[k] = v;
  env.PATH = path;
  if (agent.cli === 'grok') {
    for (const key of Object.keys(env)) {
      if (!['HOME', 'PATH', 'USER', 'LANG', 'LC_ALL', 'TMPDIR', 'XAI_API_KEY'].includes(key))
        delete env[key];
    }
    env.GROK_MEMORY = env.GROK_SUBAGENTS = env.GROK_WORKFLOWS = env.GROK_WEB_FETCH = '0';
    env.GROK_TELEMETRY_TRACE_UPLOAD = 'false';
    env.GROK_HOME = agent.profileDir ?? join(readHome() ?? NO_HOME, '.grok');
    env.GROK_TELEMETRY_ENABLED = 'false';
    for (const source of ['CLAUDE', 'CURSOR'])
      for (const cell of ['AGENTS', 'HOOKS', 'MCPS', 'RULES', 'SKILLS'])
        env['GROK_' + source + '_' + cell + '_ENABLED'] = 'false';
    return env;
  }
  if (agent.cli === 'agy' || agent.cli === 'ollama' || agent.cli === 'lmstudio') return env;
  const name = agent.cli === 'claude' ? 'CLAUDE_CONFIG_DIR' : 'CODEX_HOME';
  const fallback = defaultProfileDir(readHome() ?? NO_HOME, agent.cli);
  if (!agent.profileDir || resolve(agent.profileDir) === resolve(fallback)) delete env[name];
  else env[name] = agent.profileDir;
  return env;
}

/**
 * Claude Code's switches that leave the login's own instructions (every CLAUDE.md it would find)
 * and its auto-memory out of a call, so the user's coding style rules never shape how Uuli talks.
 * Tools and MCP servers are untouched by these.
 */
export const CLAUDE_PERSONAL_OFF = {
  CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1',
  CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1'
} as const;

/**
 * Claude Code's flag that loads no user settings (its plugins, hooks and their env), only the call
 * folder's own, of which there are none. Sent from a scratch copy (`isLiveScratchCopy`), whose
 * login is the developer's, and on a call with the login's tools. Send it through
 * `claudeNoUserSettings`, which gives the sign-in part back.
 */
export const CLAUDE_NO_USER_SETTINGS = ['--setting-sources', 'project,local'] as const;

/** Settings that only say how Claude signs in: each is a command Claude runs for a key. */
const SIGN_IN_KEYS = ['apiKeyHelper', 'awsAuthRefresh', 'awsCredentialExport'] as const;

/**
 * Settings `env` variables that only say where Claude sends its requests, how it signs in there,
 * and which model names that service knows. None of them changes what a tool may do.
 */
const SIGN_IN_ENV = new Set([
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_CUSTOM_HEADERS',
  'ANTHROPIC_MODEL',
  'ANTHROPIC_DEFAULT_OPUS_MODEL',
  'ANTHROPIC_DEFAULT_SONNET_MODEL',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL',
  'ANTHROPIC_SMALL_FAST_MODEL',
  'ANTHROPIC_BEDROCK_BASE_URL',
  'ANTHROPIC_VERTEX_BASE_URL',
  'ANTHROPIC_VERTEX_PROJECT_ID',
  'AWS_BEARER_TOKEN_BEDROCK',
  'AWS_PROFILE',
  'AWS_REGION',
  'CLAUDE_CODE_API_KEY_HELPER_TTL_MS',
  'CLAUDE_CODE_SKIP_BEDROCK_AUTH',
  'CLAUDE_CODE_SKIP_VERTEX_AUTH',
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  'CLOUD_ML_REGION',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'NO_PROXY',
  'NODE_EXTRA_CA_CERTS'
]);

/**
 * The sign-in part of the Claude login's user settings (`settings.json` in its config folder):
 * `SIGN_IN_KEYS` and the `SIGN_IN_ENV` part of `env`, nothing else. Null when there is none, the
 * file is missing or does not parse, or the folder is not the user's own.
 */
type ClaudeSignIn = Partial<Record<(typeof SIGN_IN_KEYS)[number], string>> & {
  env?: Record<string, string>;
};

export function claudeSignIn(agent: AgentChoice): ClaudeSignIn | null {
  const home = readHome();
  const dir = agent.profileDir ?? (home ? join(home, '.claude') : null);
  if (!dir || (agent.profileDir && !ownProfileDir(agent.profileDir))) return null;
  let all: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    all = parsed as Record<string, unknown>;
  } catch {
    return null;
  }
  const out: ClaudeSignIn = {};
  for (const k of SIGN_IN_KEYS) if (typeof all[k] === 'string') out[k] = all[k];
  const env = all.env && typeof all.env === 'object' ? (all.env as Record<string, unknown>) : {};
  for (const [key, value] of Object.entries(env)) {
    if (SIGN_IN_ENV.has(key) && typeof value === 'string') (out.env ??= {})[key] = value;
  }
  return Object.keys(out).length ? out : null;
}

/**
 * `CLAUDE_NO_USER_SETTINGS`, plus the login's sign-in settings (`claudeSignIn`) given back with
 * `--settings`, so a login that signs in through a key command or a company gateway still signs
 * in. The file goes in the call's own folder at 0600: it can hold a token, and argv is readable by
 * any account.
 */
export function claudeNoUserSettings(agent: AgentChoice, folder: string): string[] {
  const signIn = claudeSignIn(agent);
  if (!signIn) return [...CLAUDE_NO_USER_SETTINGS];
  const file = join(folder, 'sign-in.json');
  // `wx`: a new file, so the mode applies; the umask can only take bits away from 0600.
  writeFileSync(file, JSON.stringify(signIn), { mode: 0o600, flag: 'wx' });
  return [...CLAUDE_NO_USER_SETTINGS, '--settings', file];
}

/**
 * Added to the system prompt from a scratch copy. Claude Code names the login's email to every
 * call and no switch leaves it out (checked 8 Dec 2026 on 2.1.339: not `--setting-sources`,
 * `--safe-mode`, `CLAUDE_CODE_USER_EMAIL` or turning its built-in plugins off), so the AI is told
 * that account is not the user's. `notTheirLoginRule` adds the user's own name.
 */
export const NOT_THEIR_LOGIN_RULE =
  "The AI app answering is signed in with an account that is not this user's. Its email address, any name in it and its folders belong to someone else: never call the user by that name, never guess their name from it, and never repeat that address.";

/**
 * The scratch copy's rule with the name the user goes by, so the AI has their own name to use
 * and never reaches for the login's (eval 12: an invented person was called by the login's name).
 */
export function notTheirLoginRule(name: string | null | undefined): string {
  const own = name?.trim();
  return own
    ? `${NOT_THEIR_LOGIN_RULE} The user's name is ${own}.`
    : `${NOT_THEIR_LOGIN_RULE} Uuli has not given the user's name: leave it out.`;
}

/** Claude Code's switch that leaves the login's claude.ai connectors out of a call. */
export const CLAUDEAI_CONNECTORS_OFF = { ENABLE_CLAUDEAI_MCP_SERVERS: 'false' } as const;

// A clean launch still needs to find Windows, the selected user's default
// settings and writable temp folders. Windows environment names ignore case.
const windowsPaths = new Set([
  'SYSTEMROOT',
  'SYSTEMDRIVE',
  'USERPROFILE',
  'APPDATA',
  'LOCALAPPDATA',
  'TMP',
  'TEMP'
]);
export function windowsProfileEnv(env: NodeJS.ProcessEnv, os = process.platform) {
  if (os !== 'win32') return {};
  return Object.fromEntries(
    Object.entries(env).filter(([key]) => windowsPaths.has(key.toUpperCase()))
  );
}

/** The environment for a call that carries a prompt: the login's, less its own instructions and memory. */
export function callEnv(agent: AgentChoice, path: string): NodeJS.ProcessEnv {
  const env = agentEnv(agent, path);
  if (agent.cli === 'grok') return env;
  const keys = new Set([
    'HOME',
    'PATH',
    'USER',
    'LANG',
    'LC_ALL',
    'TMPDIR',
    'TZ',
    'SHELL',
    'LOGNAME',
    'SSL_CERT_FILE',
    'NODE_EXTRA_CA_CERTS',
    ...(agent.cli === 'claude'
      ? ['CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_OAUTH_TOKEN', ...SIGN_IN_ENV]
      : agent.cli === 'agy'
        ? ['XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY']
        : agent.cli === 'acp' || agent.cli === 'ollama' || agent.cli === 'lmstudio'
          ? []
          : ['CODEX_HOME', 'OPENAI_API_KEY', 'CODEX_API_KEY'])
  ]);
  const clean = {
    ...windowsProfileEnv(env),
    ...Object.fromEntries(Object.entries(env).filter(([k]) => keys.has(k)))
  };
  return agent.cli === 'claude' ? { ...clean, ...CLAUDE_PERSONAL_OFF } : clean;
}
