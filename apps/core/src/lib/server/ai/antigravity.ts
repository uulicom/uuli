// Google Antigravity CLI (`agy`) driver: model discovery, isolated print-mode execution,
// streaming NDJSON adaptation, structured output parsing, tool usage accounting and native work.
import {
  catalogKey,
  metadata,
  rememberModels,
  snapshot,
  ttl,
  type Catalog
} from './model-catalog.ts';
import { modelLabel, modelId } from '../../chats/models.ts';
import { callEnv, ownProfileDir } from '../agent-env.ts';
import { defaultProfileDir } from '@uuli/funnel';
import { readHome, NO_HOME } from '../homes.ts';
import { providerTemp, releaseProviderTemp } from './provider-temp.ts';
import { symlinkSync, copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { AgentChoice, ToolUse } from '@uuli/contract';
import { isSandboxed, pathList, run } from '@uuli/platform';
import type { ChatMode, ModelOption } from '../../chats/models.ts';
import { LIVE_SERVER, type LiveServer } from '../agent-tools.ts';
import { record } from '../diagnostics.ts';
import { acpArgs, acpDriver, acpSupported } from './agy-acp.ts';
import { nativeInput, outputTail, shellTool } from './native-progress.ts';
import { observePlan } from './plan-usage.ts';
import { jsonEvents, parseObject } from './tools-used.ts';
type CliRun = import('./run.ts').CliRun;
type CliRunner = import('./run.ts').CliRunner;
type NativeWork = import('./native-work.ts').NativeWork;

const AGY_EFFORTS = ['none', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
const EFFORT_SUFFIX = /^(.+)-(none|low|medium|high|xhigh|max)$/i;
const LABEL_EFFORT_SUFFIX = /\s*\((?:none|low|medium|high|xhigh|max)\)\s*$/i;

interface AgyVariantEntry {
  variants: Map<string, string> | null;
  defaultEffort: string;
}

const FALLBACK_SPEC: readonly {
  id: string;
  label: string;
  efforts: readonly string[];
  defaultEffort: string;
  suffixed: boolean;
}[] = [
  {
    id: 'gemini-4-neon',
    label: 'Gemini Neon',
    efforts: ['low', 'medium', 'high', 'xhigh'],
    defaultEffort: 'high',
    suffixed: true
  },
  {
    id: 'gemini-4-carbon',
    label: 'Gemini Carbon',
    efforts: ['low', 'medium', 'high'],
    defaultEffort: 'medium',
    suffixed: true
  },
  {
    id: 'gemini-helium',
    label: 'Gemini Helium',
    efforts: ['low', 'medium', 'high', 'xhigh'],
    defaultEffort: 'high',
    suffixed: true
  },
  {
    id: 'gemini-4-hydrogen',
    label: 'Gemini Hydrogen',
    efforts: ['low', 'medium', 'high', 'xhigh'],
    defaultEffort: 'high',
    suffixed: true
  },
  {
    id: 'gemini-pro-orchestrator-neon',
    label: 'Orchestrator (Neon)',
    efforts: ['low', 'medium', 'high', 'xhigh'],
    defaultEffort: '',
    suffixed: false
  },
  {
    id: 'gemini-pro-orchestrator',
    label: 'Orchestrator (Carbon)',
    efforts: ['low', 'medium', 'high', 'xhigh'],
    defaultEffort: '',
    suffixed: false
  },
  {
    id: 'claude-opus-5-5',
    label: 'Claude Opus 5.5',
    efforts: ['low', 'medium', 'high'],
    defaultEffort: 'medium',
    suffixed: true
  },
  {
    id: 'claude-sonnet-5-5',
    label: 'Claude Sonnet 5.5',
    efforts: ['low', 'medium', 'high'],
    defaultEffort: 'medium',
    suffixed: true
  }
];

/** Fallback model list used in sandboxes or when `agy models` is unavailable. */
export const AGY_FALLBACK_MODELS: readonly ModelOption[] = FALLBACK_SPEC.map((m) => ({
  id: m.id,
  label: m.label,
  efforts: m.suffixed ? [...m.efforts] : [],
  defaultEffort: m.defaultEffort
}));

const FALLBACK_VARIANTS = new Map<string, AgyVariantEntry>(
  FALLBACK_SPEC.map((m) => [
    m.id,
    {
      variants: m.suffixed ? new Map(m.efforts.map((e) => [e, `${m.id}-${e}`])) : null,
      defaultEffort: m.defaultEffort
    }
  ])
);

/** Splits a suffixed `agy models` ID like `gemini-4-neon-high` into base model and effort. */
export function splitAgyModel(
  id: string,
  label?: string
): { baseId: string; effort: string; baseLabel: string } | null {
  const match = EFFORT_SUFFIX.exec(id);
  if (!match) return null;
  const baseId = match[1];
  const effort = match[2].toLowerCase();
  const baseLabel = label ? label.replace(LABEL_EFFORT_SUFFIX, '').trim() : '';
  return { baseId, effort, baseLabel };
}

function parseAgyCatalog(stdout: string): {
  models: ModelOption[];
  variants: Map<string, AgyVariantEntry>;
} {
  interface Group {
    id: string;
    label: string;
    firstEffort: string;
    variants: Map<string, string> | null;
  }
  const groups = new Map<string, Group>();
  const seenRaw = new Set<string>();
  for (const rawLine of stdout.split('\n')) {
    const cleaned = (rawLine.split('\r').pop() ?? '').trim();
    if (!cleaned || /^fetching\b/i.test(cleaned)) continue;
    const match = /^([a-z0-9][a-z0-9._:/+-]{0,119})\s+(.+)$/i.exec(cleaned);
    if (!match) continue;
    const id = match[1];
    const label = modelLabel(match[2].trim());
    if (!id || !label || seenRaw.has(id)) continue;
    seenRaw.add(id);

    const split = splitAgyModel(id, label);
    if (split) {
      let group = groups.get(split.baseId);
      if (!group?.variants) {
        if (!group && groups.size >= 100) continue;
        group = {
          id: split.baseId,
          label: split.baseLabel || label,
          firstEffort: split.effort,
          variants: new Map()
        };
        groups.set(split.baseId, group);
      }
      group.variants?.set(split.effort, id);
    } else {
      if (groups.has(id) || groups.size >= 100) continue;
      groups.set(id, { id, label, firstEffort: '', variants: null });
    }
  }

  const models: ModelOption[] = [];
  const variants = new Map<string, AgyVariantEntry>();
  for (const g of groups.values()) {
    if (g.variants) {
      const efforts = AGY_EFFORTS.filter((e) => g.variants!.has(e));
      // `agy models` promotes the default effort first when it differs from the lowest tier
      // (e.g. `high` for Neon, `medium` for Carbon). When listed lowest-first, prefer `medium`.
      const promoted = g.firstEffort && g.firstEffort !== efforts[0];
      const defaultEffort = promoted
        ? g.firstEffort
        : efforts.includes('medium')
          ? 'medium'
          : g.firstEffort || efforts[0] || '';
      models.push({ id: g.id, label: g.label, efforts: [...efforts], defaultEffort });
      variants.set(g.id, { variants: g.variants, defaultEffort });
    } else {
      models.push({
        id: g.id,
        label: g.label,
        efforts: [],
        defaultEffort: ''
      });
      variants.set(g.id, { variants: null, defaultEffort: '' });
    }
  }
  return { models, variants };
}

/**
 * Parses `agy models` stdout lines such as `gemini-4-neon-high  Gemini Neon (High)` into
 * clean base models with reasoning levels folded into `efforts`.
 */
export function parseAgyModels(stdout: string): ModelOption[] {
  return parseAgyCatalog(stdout).models;
}

const agyDefault: AgentChoice = { cli: 'agy' };
type AgyCatalog = ReturnType<typeof parseAgyCatalog> & { at: number; stale?: boolean };
const modelsCache = new Map<string, AgyCatalog>();
const listing = new Map<string, Promise<ModelOption[]>>();
type ModelLister = (agent: AgentChoice) => Promise<string | null>;
let testLister: ModelLister | null = null;
export function useAgyModelLister(lister: ModelLister | null) {
  testLister = lister;
  modelsCache.clear();
}

// agy resolves its login relative to HOME. Provide only the selected alternate
// profile in a private home, shared by discovery and the actual turn.
function profileHome(agent: AgentChoice, root: string): Record<string, string> {
  const dir = agent.profileDir;
  if (!dir || dir === defaultProfileDir(readHome() ?? NO_HOME, 'agy')) return {};
  if (!ownProfileDir(dir)) throw Error('Invalid Antigravity profile.');
  const home = join(root, 'profile');
  mkdirSync(join(home, '.gemini'), { recursive: true, mode: 0o700 });
  symlinkSync(dir, join(home, '.gemini', 'antigravity-cli'), 'dir');
  return {
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: join(home, '.config'),
    XDG_CACHE_HOME: join(home, '.cache')
  };
}
async function readModels(agent: AgentChoice) {
  if (testLister) return testLister(agent);
  if (isSandboxed()) return;
  return metadata(agent, async (signal) => {
    const cwd = providerTemp();
    try {
      const env = { ...callEnv(agent, await pathList()), ...profileHome(agent, cwd) };
      if (signal.aborted) return;
      const res = await run('agy', ['models'], {
        env,
        cwd,
        timeoutMs: 10000,
        maxBuffer: 256 * 1024
      });
      return res.ok && !signal.aborted ? res.stdout : undefined;
    } finally {
      releaseProviderTemp(cwd);
    }
  });
}
function restore(data: Catalog & { at: number }): AgyCatalog {
  const variants = new Map<string, AgyVariantEntry>();
  for (const m of data.models)
    variants.set(m.id, { variants: null, defaultEffort: m.defaultEffort });
  for (const [base, level, id] of data.wires ?? []) {
    const entry = variants.get(base);
    if (entry && modelId(id)) (entry.variants ??= new Map()).set(level, id);
  }
  return { models: data.models, variants, at: data.at };
}
async function saveAgy(agent: AgentChoice, parsed: ReturnType<typeof parseAgyCatalog>) {
  const data = { ...parsed, at: Date.now() };
  modelsCache.set(catalogKey(agent), data);
  if (!testLister) {
    const wires: [string, string, string][] = [];
    for (const [base, entry] of parsed.variants)
      for (const [level, id] of entry.variants ?? []) wires.push([base, level, id]);
    await rememberModels(agent, { models: parsed.models, wires }).catch(() => {});
  }
  return parsed.models;
}
export function agyStatus(agent: AgentChoice) {
  const data = modelsCache.get(catalogKey(agent));
  return !data ? ('fallback' as const) : data.stale ? ('cached' as const) : undefined;
}
export async function listAgyModels(agent = agyDefault, fresh = false): Promise<ModelOption[]> {
  const key = catalogKey(agent);
  const pending = listing.get(key);
  if (pending) return pending;
  const load = async () => {
    let prior = modelsCache.get(key);
    if (!prior && !testLister) {
      const saved = await snapshot(agent).catch(() => undefined);
      if (saved) modelsCache.set(key, (prior = restore(saved)));
    }
    if (!fresh && prior) {
      if (Date.now() - prior.at >= ttl) {
        prior.stale = true;
        // Start only after the current in-flight read is released.
        setTimeout(() => void listAgyModels(agent, true).catch(() => {}), 0).unref();
      }
      return prior.models;
    }
    const stdout = await readModels(agent).catch(() => null);
    const parsed = stdout ? parseAgyCatalog(stdout) : null;
    if (parsed?.models.length) return saveAgy(agent, parsed);
    if (prior) {
      modelsCache.set(key, { ...prior, at: Date.now(), stale: true });
      return prior.models;
    }
    return AGY_FALLBACK_MODELS.map((m) => ({ ...m, efforts: [...m.efforts] }));
  };
  const result = load().finally(() => listing.delete(key));
  listing.set(key, result);
  return result;
}

export function agyEffort(value?: string): string | undefined {
  return value && (AGY_EFFORTS as readonly string[]).includes(value) ? value : undefined;
}

/** Normalizes a suffixed model ID from settings.json (e.g. `gemini-4-neon-high`) into base model + effort. */
export function normalizeAgyChoice(
  rawModel: string,
  rawEffort: string,
  listed: readonly ModelOption[]
): { model: string; effort: string } {
  const split = splitAgyModel(rawModel);
  if (split) {
    const base = listed.find((m) => m.id === split.baseId);
    if (base?.efforts.includes(split.effort)) {
      const effort = rawEffort && base.efforts.includes(rawEffort) ? rawEffort : split.effort;
      return { model: base.id, effort: base.efforts.includes(effort) ? effort : '' };
    }
  }
  return { model: rawModel, effort: rawEffort };
}

/** Maps a grouped `{ model, effort }` choice back to the exact `--model` / `--effort` flags `agy` expects. */
export function resolveAgyModel(
  model?: string,
  effort?: string,
  agent = agyDefault
): { model?: string; effort?: string } {
  if (!model) return effort ? { effort } : {};
  const known = modelsCache.get(catalogKey(agent))?.variants ?? FALLBACK_VARIANTS;
  const split = splitAgyModel(model);
  if (split && (!effort || effort === split.effort)) return { model };
  if (split && !known.get(split.baseId)?.variants)
    throw Error('The selected Antigravity variant conflicts with the reasoning level.');
  const entry = known.get(split?.baseId ?? model);
  if (entry?.variants) {
    const wire = entry.variants.get(effort || entry.defaultEffort);
    if (!wire) throw Error('Antigravity did not list that reasoning level.');
    return { model: wire };
  }
  return effort ? { model, effort } : { model };
}

type UsageReader = () => Promise<string | null>;
let testUsageReader: UsageReader | null = null;

/** For tests: replace `agy usage --json` polling. */
export function useAgyUsageReader(reader: UsageReader | null): void {
  testUsageReader = reader;
}

/** Refreshes Antigravity 5h and weekly quota windows in the background (throttled to 60s). */
export async function refreshAgyPlanUsage(agent: AgentChoice, model?: string): Promise<void> {
  if (agent.cli !== 'agy') return;
  const plan = observePlan(agent);
  const at = plan.begin();
  if (at === undefined) return;
  let stdout: string | null = null;
  if (testUsageReader) {
    stdout = await testUsageReader().catch(() => null);
  } else if (!isSandboxed()) {
    const path = await pathList();
    const root = providerTemp();
    try {
      const res = await run('agy', ['usage', '--json'], {
        env: { ...callEnv(agent, path), ...profileHome(agent, root) },
        cwd: root,
        timeoutMs: 10_000,
        maxBuffer: 256 * 1024
      }).catch(() => null);
      if (res?.ok) stdout = res.stdout;
    } finally {
      releaseProviderTemp(root);
    }
  }
  if (!stdout) return;
  const parsed = parseObject(stdout);
  if (parsed) plan.agy(parsed, model, at);
}

/** Context window token limit for Antigravity models. */
export function agyContextLimit(model?: string): number {
  const id = (model ?? '').toLowerCase();
  if (id.includes('claude')) return id.includes('1m') ? 1_000_000 : 200_000;
  return 1_000_000;
}

function agyUsedTokens(raw: unknown): number | null {
  const u = asObj(raw);
  const input =
    typeof u.input_tokens === 'number' && Number.isSafeInteger(u.input_tokens) ? u.input_tokens : 0;
  const cached =
    typeof u.cache_read_tokens === 'number' && Number.isSafeInteger(u.cache_read_tokens)
      ? u.cache_read_tokens
      : 0;
  const output =
    typeof u.output_tokens === 'number' && Number.isSafeInteger(u.output_tokens)
      ? u.output_tokens
      : 0;
  const used = input + cached + output;
  return used > 0 ? used : null;
}

export interface AgyTurn {
  interactive?: boolean;
  agent: AgentChoice;
  cwd: string;
  system: string;
  prompt: string;
  pictures: { path: string }[];
  search: boolean;
  live?: LiveServer;
  guest?: boolean;
  bindInput?: import('./steering.ts').BindInput;
  mode?: ChatMode;
  native?: NativeWork;
  // A sandboxed ACP assignment is never a native Developer Mode session.
  workerSession?: import('../live/session.ts').Session;
  schema: string | null;
  model?: string;
  effort?: string;
  ms: number;
  signal?: AbortSignal;
  turnTime?: CliRun['turnTime'];
  onLine?: CliRun['onLine'];
}

// Isolated processes share the CLI's startup lock. Let the next one launch as
// soon as this one initializes, exits, or has had a short head start.
let nextStartup = Promise.resolve();
async function staggerStartup() {
  const previous = nextStartup;
  const { promise, resolve } = Promise.withResolvers<void>();
  nextStartup = promise;
  await previous;
  const timer = setTimeout(resolve, 3000);
  timer.unref();
  return () => {
    clearTimeout(timer);
    resolve();
  };
}

let capability: { at: number; profile?: string; available: boolean } | undefined;
async function supportsAcp(t: AgyTurn, runCli: CliRunner) {
  // Never spend a login for discovery in a test. Only chat uses ACP. Background
  // structured extraction keeps the isolated CLI's strict JSON schema contract.
  if (!t.interactive || isSandboxed() || t.signal?.aborted) return false;
  if (capability && capability.profile === t.agent.profileDir && Date.now() - capability.at < ttl)
    return capability.available;
  const help = await runCli({
    agent: t.agent,
    cli: 'agy',
    cwd: t.cwd,
    signal: t.signal,
    args: ['acp', '--help'],
    input: '',
    ms: 10000
  });
  if (help.timedOut || t.signal?.aborted)
    throw new Error('Antigravity capability check interrupted.');
  const available = help.code === 0 && acpSupported(help.stdout + '\n' + help.stderr);
  capability = { profile: t.agent.profileDir, at: Date.now(), available };
  return available;
}

/**
 * Run interactive turns on ACP when available. Older CLIs, background jobs and restricted guests use stream-json.
 * Prompts travel strictly on stdin (never argv). Non-native legacy calls run isolated in `cwd` with
 * `--sandbox --no-server --disable-slash-commands`, session-only `--settings` and a private
 * `.agents/mcp_config.json` when Uuli turn tools are on. Never mutates `~/.gemini/antigravity-cli/settings.json`.
 */
export async function agyTurn(t: AgyTurn, runCli: CliRunner) {
  const dir = t.agent.profileDir;
  if (!dir || dir === defaultProfileDir(readHome() ?? NO_HOME, 'agy')) return runAgy(t, runCli);
  const root = providerTemp();
  try {
    const env = profileHome(t.agent, root);
    return await runAgy(t, (request) => runCli({ ...request, env: { ...request.env, ...env } }));
  } finally {
    releaseProviderTemp(root);
  }
}

async function runAgy(t: AgyTurn, runCli: CliRunner) {
  const { cwd, agent, signal, live, native } = t;
  const settingsPath = join(cwd, 'agy-settings.json');
  // Only a verified native Auto session may bypass provider prompts. In
  // print mode agy otherwise refuses even Uuli's own guarded MCP calls.
  if (
    native &&
    (!live || t.mode !== (native.reviewMode ?? 'auto') || (native.reviewMode && !native.trusted))
  ) {
    throw new Error('Antigravity permissions changed.');
  }
  const start = performance.now();
  let initialized = false;
  let release: (() => void) | undefined;
  const onLine = (line: string) => {
    const raw = parseObject(line);
    if (!initialized && raw?.event === 'init') {
      initialized = true;
      t.turnTime?.agyInit();
      release?.();
      record('agy.startup', { phase: 'init', ms: Math.round(performance.now() - start) });
    }
    if (
      raw?.event === 'step_update' &&
      str(asObj(raw.step_update).step_type).toLowerCase() !== 'user_input'
    )
      t.turnTime?.agyStep();
    t.onLine?.(line);
  };
  if (t.model && !modelsCache.has(catalogKey(agent))) await listAgyModels(agent);
  const resolved = resolveAgyModel(t.model, t.effort, agent);
  if (await supportsAcp(t, runCli)) {
    return runCli({
      cli: 'agy',
      agent,
      native,
      cwd,
      args: acpArgs(t),
      input: '',
      driver: acpDriver(
        t,
        resolved.model,
        resolved.effort,
        undefined,
        undefined,
        undefined,
        async (live) => {
          const labels = new Map(live.labels);
          const parsed = live.models.length
            ? parseAgyCatalog(
                live.models.map((id) => id + '  ' + (labels.get(id) ?? id)).join('\n')
              )
            : modelsCache.get(catalogKey(agent));
          if (!parsed || (!live.models.length && !live.reasoning)) return;
          for (const option of parsed.models) {
            if (parsed.variants.get(option.id)?.variants || !live.reasoning) continue;
            option.efforts = live.reasoning.values;
            option.defaultEffort = live.reasoning.current;
          }
          if (parsed.models.length) await saveAgy(agent, parsed);
        }
      ),
      ms: t.ms,
      signal,
      turnTime: t.turnTime,
      onLine
    });
  }
  const sessionSettings =
    native && !native.reviewMode
      ? { agentMode: 'auto' }
      : {
          agentMode: 'plan',
          permissions: {
            allow: live ? ['mcp(' + LIVE_SERVER + '/*)'] : [],
            deny: [
              'command(*)',
              'write_file(*)',
              ...(t.guest ? ['read_file(*)'] : []),
              ...(t.search ? [] : ['read_url(*)']),
              'execute_url(*)'
            ]
          }
        };
  writeFileSync(settingsPath, JSON.stringify(sessionSettings), { flag: 'wx', mode: 0o600 });

  if (live) {
    const agentsDir = join(cwd, '.agents');
    mkdirSync(agentsDir, { mode: 0o700, recursive: true });
    writeFileSync(
      join(agentsDir, 'mcp_config.json'),
      JSON.stringify({
        mcpServers: {
          [LIVE_SERVER]: {
            serverUrl: live.url,
            headers: { Authorization: 'Bearer ' + live.token }
          }
        }
      }),
      { flag: 'wx', mode: 0o600 }
    );
  }

  let schemaPath: string | undefined;
  if (t.schema) {
    schemaPath = join(cwd, 'schema.json');
    writeFileSync(schemaPath, t.schema, { flag: 'wx', mode: 0o600 });
  }

  // Stage attached pictures inside the private call directory so sandboxed agy can inspect them.
  const stagedPictures: string[] = [];
  if (t.pictures.length) {
    const picDir = join(cwd, 'attachments');
    mkdirSync(picDir, { mode: 0o700, recursive: true });
    for (const [i, pic] of t.pictures.entries()) {
      const dest = join(picDir, `${i + 1}-${basename(pic.path)}`);
      copyFileSync(pic.path, dest);
      stagedPictures.push(dest);
    }
  }

  const args: string[] = [
    '--input-format',
    'stream-json',
    '--output-format',
    'stream-json',
    '--settings',
    settingsPath
  ];
  if (native) {
    if (native.reviewMode) args.push('--mode', 'plan');
    else args.push('--mode', 'auto', '--dangerously-skip-permissions');
    if (live) args.push('--add-dir', cwd);
    if (native.thread?.resume) args.push('--conversation', native.thread.resume);
  } else {
    args.push('--no-server', '--disable-slash-commands', '--sandbox');
  }
  if (resolved.model) args.push('--model', resolved.model);
  if (resolved.effort) args.push('--effort', resolved.effort);
  if (schemaPath) args.push('--json-schema', schemaPath);

  const pictureNote = stagedPictures.length
    ? `\n\nAttached images:\n${stagedPictures.map((p) => `- ${p}`).join('\n')}`
    : '';
  const body = native?.thread?.resume
    ? `${t.system}\n\n${native.thread.prompt}${pictureNote}`
    : `${t.system}\n\n${t.prompt}${pictureNote}`;
  const input = `${JSON.stringify({ event: 'user', message: { content: body } })}\n`;

  release = native ? undefined : await staggerStartup();
  try {
    if (signal?.aborted) return { code: null, stdout: '', stderr: 'stopped', timedOut: false };
    return await runCli({
      cli: 'agy',
      agent,
      native,
      cwd,
      args,
      input,
      ...(t.bindInput && live ? { streamInput: agyInput(t.bindInput, signal) } : {}),
      ms: t.ms,
      signal,
      turnTime: t.turnTime,
      onLine
    });
  } finally {
    release?.();
  }
}

// Stream-json processes each user frame in order. A result settles one
// frame, so keep stdin open until all accepted follow-ups have a result.
export function agyInput(
  bind: import('./steering.ts').BindInput,
  signal?: AbortSignal
): NonNullable<CliRun['streamInput']> {
  return (stdin) => {
    let pending = 1;
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      bind();
      signal?.removeEventListener('abort', close);
      if (!stdin.destroyed) stdin.end();
    };
    stdin.once('error', close);
    signal?.addEventListener('abort', close, { once: true });
    bind(async (text, files) => {
      if (closed || signal?.aborted || !stdin.writable || files?.some((f) => f.picture))
        return 'queue';
      pending++;
      return new Promise((resolve) => {
        stdin.write(JSON.stringify({ event: 'user', message: { content: text } }) + '\n', (e) =>
          resolve(e ? 'unknown' : 'sent')
        );
      });
    });
    return {
      line(text) {
        const raw = parseObject(text);
        if (raw?.event === 'result' && --pending === 0) close();
      },
      close
    };
  };
}

function asObj(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

function agyToolDetails(step: Record<string, unknown>): {
  name: string;
  input: Record<string, unknown>;
  output: string;
} {
  const info = asObj(step.tool_info);
  const params = asObj(info.parameters);
  const rawName = str(step.tool_name) || str(info.name) || str(step.name) || str(step.step_type);
  const output = str(info.output) || str(step.tool_output) || str(step.output);

  if (rawName === 'call_mcp_tool') {
    const server = str(params.ServerName) || str(params.server_name);
    const mcpTool = str(params.ToolName) || str(params.tool_name);
    if (server && mcpTool) {
      return {
        name: `mcp__${server}__${mcpTool}`,
        input: asObj(params.Arguments ?? params.arguments),
        output
      };
    }
  }
  const server = str(step.mcp_server_name) || str(step.server);
  const mcpTool = str(step.mcp_tool_name);
  if (server && mcpTool) {
    return {
      name: `mcp__${server}__${mcpTool}`,
      input: asObj(step.tool_input ?? step.arguments ?? step.input ?? params),
      output
    };
  }
  return {
    name: rawName || 'tool',
    input: asObj(info.parameters ?? step.tool_input ?? step.arguments ?? step.input),
    output
  };
}

const canceled = (state: string) => state === 'CANCELED' || state === 'CANCELLED';
const failed = (state: string) => state === 'ERROR' || state === 'FAILED';

// A continuation must never repeat a command, write, unknown tool or approval.
const reads = new Set([
  'read_file',
  'view_file',
  'list_dir',
  'list_folder',
  'grep_search',
  'find_by_name',
  'search_files',
  'mcp__uuli-local__read_file',
  'mcp__uuli-local__list_folder',
  'mcp__uuli-local__search_files',
  'mcp__uuli-local__search_memory'
]);

function denial(value: unknown) {
  return /permission check failed|user denied permission/i.test(
    str(value) || str(asObj(value).message)
  );
}

const NON_TOOL_STEPS = new Set([
  '',
  'error',
  'error_message',
  'retry',
  'user_input',
  'agent_response',
  'thinking',
  'thought',
  'finish',
  'text_response',
  'status'
]);

/**
 * Adapts Antigravity's `stream-json` NDJSON events (`init`, `step_update`, `result`) into
 * normalized Claude-shaped events so `AnswerProgress`, `TurnTime`, `turn-metrics` and `call-log`
 * stream live text, thinking and tool steps identically across providers.
 */
export function agyStreamAdapter(
  onNormalized: (event: Record<string, unknown>) => void,
  opts: {
    progress?: NativeWork['progress'];
    structured?: boolean;
    model?: string;
    onStepUsage?: (id: string, usage: unknown) => void;
    onConversationId?: (id: string) => void;
  } = {}
): (rawLine: string) => void {
  const activeTools = new Set<string>();
  const thinkingBlocks = new Set<number>();
  const reportedErrors = new Set<string>();
  let retries = 0;
  // Only closed statuses leave this adapter. Neither errors nor thoughts are display text.
  const streamError = (line: string, retry: boolean) => {
    const idle = /stream idle timeout/i.test(line);
    const retrying = retry || /retrying|will retry|API error \(attempt \d+\)/i.test(line);
    record(
      'provider.failure',
      { provider: 'agy', reason: idle ? 'stream-idle' : 'stream' },
      'warn'
    );
    if (retrying) record('provider.retries', { provider: 'agy', retries: ++retries });
    onNormalized({ type: 'agy.stream', reason: idle ? 'idle' : 'error', retrying });
  };
  let sawStart = false;
  let completed = 0;
  let activeModel = opts.model ?? '';
  let latestContextUsed: number | null = null;
  const emitContext = (used: number | null) => {
    if (!used) return;
    const limit = agyContextLimit(activeModel);
    if (limit > 0) onNormalized({ type: 'context.window', used, limit });
  };
  return (rawLine: string) => {
    const raw = parseObject(rawLine);
    if (!raw) return;
    const kind = str(raw.event) || str(raw.type);
    if (kind === 'error' || kind === 'error_message' || kind === 'retry') {
      streamError(rawLine, kind === 'retry');
      return;
    }
    // Allow tests or drivers that already emit normalized events to pass through cleanly.
    if (typeof raw.type === 'string' && !raw.event) {
      onNormalized(raw);
      return;
    }
    if (kind === 'init') {
      const init = asObj(raw.init);
      const convId = str(raw.conversation_id) || str(init.conversation_id);
      if (convId) opts.onConversationId?.(convId);
      const model = str(init.model);
      if (model) activeModel = model;
      if (!sawStart) {
        sawStart = true;
        onNormalized({ type: 'stream_event', event: { type: 'message_start' } });
      }
      return;
    }
    if (kind === 'step_update') {
      const step = asObj(raw.step_update);
      const convId = str(step.conversation_id);
      if (convId) opts.onConversationId?.(convId);
      const stepIndex = typeof step.step_index === 'number' ? step.step_index : 0;
      const stepType = str(step.step_type).toLowerCase();
      const state = str(step.state).toUpperCase();
      if (!sawStart) {
        sawStart = true;
        onNormalized({ type: 'stream_event', event: { type: 'message_start' } });
      }
      const id = 'agy-step-' + (completed ? completed + '-' : '') + stepIndex;
      // A failed tool still needs a paired tool_result. Provider failures are not tools.
      const streamFailure =
        (step.error || state === 'ERROR') &&
        (NON_TOOL_STEPS.has(stepType) || /stream idle timeout|API error \(attempt/i.test(rawLine));
      if (
        stepType === 'error_message' ||
        stepType === 'error' ||
        stepType === 'retry' ||
        streamFailure
      ) {
        // A single failed step can be updated several times, including on a later attempt.
        const attempt = /API error \(attempt (\d+)\)/i.exec(rawLine)?.[1];
        const key = attempt ? 'attempt-' + attempt : id;
        if (typeof step.step_index !== 'number' || !reportedErrors.has(key)) {
          reportedErrors.add(key);
          streamError(rawLine, stepType === 'retry');
        }
        if (activeTools.delete(id)) {
          onNormalized({
            type: 'user',
            message: {
              content: [{ type: 'tool_result', tool_use_id: id, is_error: true, content: '' }]
            }
          });
        }
        return;
      }
      if (stepType === 'agent_response' && step.usage) {
        if (Number.isSafeInteger(step.step_index) && stepIndex >= 0)
          opts.onStepUsage?.(id, step.usage);
        const used = agyUsedTokens(step.usage);
        if (used) {
          latestContextUsed = used;
          emitContext(used);
        }
      }
      const thinking = str(step.thinking_delta) || str(step.thought_delta);
      if (
        (thinking || stepType === 'thinking' || stepType === 'thought') &&
        !thinkingBlocks.has(stepIndex)
      ) {
        thinkingBlocks.add(stepIndex);
        onNormalized({
          type: 'stream_event',
          event: {
            type: 'content_block_start',
            index: stepIndex,
            content_block: { type: 'thinking' }
          }
        });
      }
      if (thinking) {
        // A constant heartbeat keeps the stream alive without copying private reasoning.
        onNormalized({
          type: 'stream_event',
          event: {
            type: 'content_block_delta',
            index: stepIndex,
            delta: { type: 'thinking_delta', thinking: '…' }
          }
        });
      }
      const delta = str(step.text_delta);
      if (delta) {
        onNormalized({
          type: 'stream_event',
          event: {
            type: 'content_block_delta',
            index: stepIndex,
            delta: { type: 'text_delta', text: delta }
          }
        });
      }
      if (!NON_TOOL_STEPS.has(stepType)) {
        const { name, input, output } = agyToolDetails(step);
        if (!activeTools.has(id)) {
          activeTools.add(id);
          onNormalized({
            type: 'assistant',
            message: {
              content: [{ type: 'tool_use', id, name, input }]
            }
          });
        }
        // Agy can update the same command step with the latest output before completion.
        if (opts.progress && shellTool(name)) {
          opts.progress(id, {
            ...nativeInput(name, input),
            ...(output ? { output: outputTail(output) } : {})
          });
        }
        if (state === 'DONE' || failed(state) || canceled(state)) {
          onNormalized({
            type: 'user',
            message: {
              content: [
                {
                  type: 'tool_result',
                  tool_use_id: id,
                  is_error: state !== 'DONE' || step.is_error === true,
                  content: output
                }
              ]
            }
          });
        }
      }
      return;
    }
    if (kind === 'result') {
      const res = asObj(raw.result);
      const convId = str(res.conversation_id);
      if (convId) opts.onConversationId?.(convId);
      const status = str(res.status).toUpperCase();
      emitContext(latestContextUsed ?? agyUsedTokens(res.usage));
      completed++;
      activeTools.clear();
      thinkingBlocks.clear();
      reportedErrors.clear();
      latestContextUsed = null;
      onNormalized({
        type: 'result',
        is_error: failed(status) || canceled(status) || status === 'PERMISSION_DENIED',
        result: str(res.response),
        structured_output: res.structured_output,
        usage: res.usage,
        num_turns: res.num_turns,
        duration_api_ms:
          typeof res.duration_seconds === 'number'
            ? Math.round(res.duration_seconds * 1000)
            : undefined
      });
    }
  };
}

/** Extracts final metadata (usage, turns, duration, status, conversation id) from agy stdout. */
export function agyResultMeta(stdout: string): {
  conversationId: string | null;
  status: string;
  response: string;
  finalResponse: string;
  structuredOutput: unknown;
  usage: Record<string, unknown> | undefined;
  numTurns: number | undefined;
  durationMs: number | undefined;
  hasResult: boolean;
  canceled: boolean;
  permissionDenied: boolean;
  nativeReadDenied: boolean;
  readOnly: boolean;
  wroteText: boolean;
} {
  const events = jsonEvents(stdout);
  let conversationId: string | null = null;
  let deltas = '';
  let finalResult: Record<string, unknown> | null = null;
  const usage: Record<string, number> = {};
  let turns: number | undefined, seconds: number | undefined;
  let lastText = '';
  let stepCanceled = false,
    permissionDenied = false,
    nativeReadDenied = false,
    wroteText = false;
  let readOnly = true;
  let multipleInputs = false;
  let conversationChanged = false;
  function observeId(id: string) {
    if (!id) return;
    if (conversationId && conversationId !== id) conversationChanged = true;
    conversationId = id;
  }
  for (const e of events) {
    if (e.event === 'init') {
      const id = str(e.conversation_id) || str(asObj(e.init).conversation_id);
      observeId(id);
    } else if (e.event === 'step_update') {
      const step = asObj(e.step_update);
      const id = str(step.conversation_id);
      observeId(id);
      const piece = str(step.text_delta);
      if (piece) {
        deltas += piece;
        wroteText = true;
      }
      const state = str(step.state).toUpperCase();
      const type = str(step.step_type).toLowerCase();
      const info = asObj(step.tool_info);
      const tool = agyToolDetails(step).name;
      if ((!NON_TOOL_STEPS.has(type) || step.tool_name || step.tool_info) && !reads.has(tool))
        readOnly = false;
      if (canceled(state)) stepCanceled = true;
      if (
        (failed(state) || canceled(state) || step.is_error === true) &&
        [step.error, info.output, step.tool_output, step.output].some(denial)
      ) {
        permissionDenied = true;
        if (reads.has(tool) && !tool.startsWith('mcp__')) nativeReadDenied = true;
      }
    } else if (e.event === 'result') {
      if (finalResult) multipleInputs = true;
      finalResult = asObj(e.result);
      if (str(finalResult.response).trim() || finalResult.structured_output != null)
        wroteText = true;
      lastText = deltas;
      deltas = '';
      for (const [key, n] of Object.entries(asObj(finalResult.usage)))
        if (
          (key.endsWith('_tokens') || key === 'cost_usd') &&
          typeof n === 'number' &&
          Number.isFinite(n) &&
          n >= 0
        )
          usage[key] = (usage[key] ?? 0) + n;
      if (typeof finalResult.num_turns === 'number') turns = (turns ?? 0) + finalResult.num_turns;
      if (typeof finalResult.duration_seconds === 'number')
        seconds = (seconds ?? 0) + finalResult.duration_seconds;
      const id = str(finalResult.conversation_id);
      observeId(id);
    }
  }
  const status = str(finalResult?.status).toUpperCase();
  const response = finalResult ? str(finalResult.response) || lastText : deltas;
  return {
    conversationId,
    status,
    response,
    finalResponse: str(finalResult?.response),
    canceled:
      canceled(status) ||
      (stepCanceled && !response.trim() && finalResult?.structured_output == null),
    permissionDenied: permissionDenied || status === 'PERMISSION_DENIED',
    nativeReadDenied,
    readOnly: readOnly && !multipleInputs && !conversationChanged,
    wroteText,
    structuredOutput: finalResult?.structured_output,
    usage: Object.keys(usage).length ? usage : undefined,
    numTurns: turns,
    durationMs: seconds !== undefined ? Math.round(seconds * 1000) : undefined,
    hasResult: !!finalResult
  };
}

/** Extracts tool calls made during an Antigravity stream-json run. */
export function agyToolsUsed(stdout: string): ToolUse[] | null {
  const events = jsonEvents(stdout);
  if (!events.some((e) => e.event === 'result' || e.event === 'init')) return null;
  const seen = new Map<string, { server: string; tool: string; done: boolean }>();
  let frame = 0;
  for (const e of events) {
    if (e.event === 'result') frame++;
    if (e.event !== 'step_update') continue;
    const step = asObj(e.step_update);
    const stepType = str(step.step_type).toLowerCase();
    if (NON_TOOL_STEPS.has(stepType)) continue;
    const index = frame + ':' + (typeof step.step_index === 'number' ? step.step_index : seen.size);
    const fullName = agyToolDetails(step).name;
    let server = 'builtin';
    let tool = fullName;
    if (fullName.startsWith('mcp__')) {
      const rest = fullName.slice('mcp__'.length);
      const cut = rest.indexOf('__');
      if (cut > 0) {
        server = rest.slice(0, cut);
        tool = rest.slice(cut + 2);
      }
    }
    const state = str(step.state).toUpperCase();
    const done = state === 'DONE' && step.is_error !== true;
    const prev = seen.get(index);
    seen.set(index, { server, tool, done: (prev?.done ?? false) || done });
  }
  const counts = new Map<string, ToolUse>();
  for (const item of seen.values()) {
    const key = JSON.stringify([item.server, item.tool]);
    const row = counts.get(key) ?? { server: item.server, tool: item.tool, n: 0, done: 0 };
    row.n++;
    if (item.done) row.done = (row.done ?? 0) + 1;
    counts.set(key, row);
  }
  return [...counts.values()];
}

/** Parses an Antigravity turn's final value (structured JSON or plain text). */
export function agyAnswer<T>(
  source: string | ReturnType<typeof agyResultMeta>,
  structured: boolean,
  peerReply = false
):
  | { ok: true; value: T }
  | { ok: false; why: 'failed' | 'unreadable' | 'permission_denied' | 'canceled' } {
  const meta = typeof source === 'string' ? agyResultMeta(source) : source;
  if (meta.status === 'PERMISSION_DENIED') return { ok: false, why: 'permission_denied' };
  if (failed(meta.status)) return { ok: false, why: 'failed' };
  if (
    meta.canceled ||
    !meta.hasResult ||
    (!meta.response.trim() && !(structured && meta.structuredOutput != null))
  ) {
    return {
      ok: false,
      why: meta.permissionDenied ? 'permission_denied' : meta.canceled ? 'canceled' : 'unreadable'
    };
  }
  if (structured) {
    if (meta.structuredOutput !== undefined && meta.structuredOutput !== null)
      return { ok: true, value: meta.structuredOutput as T };
    const text = meta.response.trim();
    if (!text) return { ok: false, why: 'unreadable' };
    try {
      const parsed: unknown = JSON.parse(text);
      if (parsed === null) return { ok: false, why: 'unreadable' };
      return { ok: true, value: parsed as T };
    } catch {
      // Only the completed result can speak for a peer, never earlier tool narration.
      if (
        peerReply &&
        ['DONE', 'SUCCESS'].includes(meta.status) &&
        meta.finalResponse.trim() &&
        !meta.permissionDenied &&
        !/^[[{"]/.test(text) &&
        !/\{\s*"answer"\s*:/.test(text) &&
        !/^```json/i.test(text)
      )
        return { ok: true, value: { answer: text } as T };
      return { ok: false, why: 'unreadable' };
    }
  }
  return { ok: true, value: meta.response.trim() as T };
}
