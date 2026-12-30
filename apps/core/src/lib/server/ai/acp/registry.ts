import { createHash, randomUUID } from 'node:crypto';
import { constants, createReadStream, statSync } from 'node:fs';
import { access, realpath } from 'node:fs/promises';
import { delimiter, isAbsolute } from 'node:path';
import { z } from 'zod';
import { memory } from '@uuli/memory';
import { findTool, run as runTool } from '@uuli/platform';
import { profileId } from '../../mcp-grants.ts';
import { accountDesktop, macDesktop } from '../../homes.ts';
import type { ModelOption } from '../../../chats/models.ts';
import { checkedMuse, museArgs, museProgram, museWorkspace } from './muse.ts';
import { windowsHelper } from './windows.ts';
import { obj, str, type Row } from './acp-protocol.ts';

// Kiro 3 defaults to a separately launched runtime. V2 speaks ACP in the
// reviewed executable, without allowing any child programs in the sandbox.
const kiroMacArgs = ['acp', '--agent-engine', 'v2'] as const;
export function macKiro(program: AcpLaunch) {
  return (
    process.platform === 'darwin' &&
    program.preset === 'kiro-cli' &&
    program.pins.length === 1 &&
    program.args.length === kiroMacArgs.length &&
    kiroMacArgs.every((arg, i) => program.args[i] === arg)
  );
}

// Profile names, command names and agentInfo are never diagnostic labels.
export function acpCategory(program: AcpLaunch) {
  switch (program.preset) {
    case 'agy':
      return 'acp-agy';
    case 'opencode':
      return 'acp-opencode';
    case 'cursor-agent':
      return 'acp-cursor';
    case 'gemini':
      return 'acp-gemini';
    case 'kiro-cli':
      return 'acp-kiro';
    case 'muse':
      return 'acp-muse';
    case 'pi':
      return 'acp-pi';
    default:
      return 'acp-other';
  }
}

const specs = [
  [
    'agy',
    'Antigravity',
    [
      'acp',
      '--stdio',
      '--process-per-session',
      '--disable-telemetry',
      '--include-default-customizations=false',
      '--sandbox'
    ]
  ],
  ['opencode', 'OpenCode', ['acp']],
  ['cursor-agent', 'Cursor', ['acp']],
  ['gemini', 'Gemini CLI', ['--acp']],
  ['kiro-cli', 'Kiro', process.platform === 'darwin' ? kiroMacArgs : ['acp']],
  ['muse', 'Muse Code', museArgs],
  ['pi', 'Pi', ['acp']]
] as const;

export const enabled = () =>
  macDesktop() || (accountDesktop() && (process.platform === 'linux' || !!windowsHelper()));
const name = z
  .string()
  .trim()
  .min(1)
  .max(48)
  .regex(/^[\p{L}\p{N}][\p{L}\p{N} ._()+-]*$/u);
const argument = z
  .string()
  .min(1)
  .max(512)
  .regex(/^[^\p{C}]+$/u)
  .refine(
    (s) =>
      !/(?:token|password|secret|api[-_]?key|authorization|bearer|gh[pousr]_|sk-|:\/\/[^/]*@)/i.test(
        s
      )
  );
const binary = z
  .string()
  .max(2048)
  .regex(/^[^\p{C}]+$/u)
  .refine(
    (path) => isAbsolute(path) && (process.platform !== 'win32' || /^[a-z]:\\.*\.exe$/i.test(path))
  );
export const spec = z.strictObject({
  preset: z.enum(specs.map((s) => s[0])).optional(),
  name,
  binary,
  args: z.array(argument).max(24),
  badge: z
    .string()
    .regex(/^[A-Z0-9]{1,3}$/)
    .optional()
});
const pin = z.strictObject({
  path: z.string(),
  hash: z.string().regex(/^[a-f0-9]{64}$/),
  stamp: z.string()
});
const launch = spec.extend({ pins: z.array(pin).min(1).max(2) });
const modelName = z.string().regex(/^[a-z\d][a-z\d.:_+/@-]{0,119}(?:\[1m\])?$/i);
const connection = z.strictObject({
  version: z.string().max(64),
  images: z.boolean(),
  http: z.boolean(),
  httpVerified: z.boolean().optional(),
  stdio: z.boolean().optional(),
  models: z.array(modelName).max(100),
  current: modelName.or(z.literal('')),
  modelConfig: modelName.optional()
});
const entry = launch.extend({ id: z.uuid(), connection });
export type AcpLaunch = z.infer<typeof launch>;
export type AcpSpec = z.infer<typeof spec>;
export type AcpConnection = z.infer<typeof connection>;
export type Registration = z.infer<typeof entry>;
const key = (id: string) => 'acp-profile:' + id;
export const asAgent = (id: string) => ({ cli: 'acp' as const, profileDir: id });

export async function detectAcp() {
  if (!enabled()) return [];
  const dirs = (process.env.PATH ?? '').split(delimiter).filter((dir) => isAbsolute(dir));
  return specs.map(([command, label, args]) => {
    const candidate =
      command === 'muse' ? { file: museProgram(dirs) ?? '', args: [] } : findTool(command, dirs);
    // Windows isolates a single reviewed .exe. Never run a .cmd or npm shim.
    const tool = process.platform === 'win32' && candidate?.args.length ? null : candidate;
    return {
      name: label,
      binary: tool?.file ?? '',
      args: [...(tool?.args ?? []), ...args],
      preset: command
    };
  });
}

// A preset is an installed command line, never proof of compatible protocol support.
export function capabilities(info: Row | undefined, caps: Row, session: Row): AcpConnection {
  const options = Array.isArray(session.configOptions) ? session.configOptions.map(obj) : [];
  const config = options.find(
    (o) => o.category === 'model' && o.type === 'select' && modelName.safeParse(o.id).success
  );
  const legacy = obj(session.models);
  const raw = config ? config.options : legacy.availableModels;
  const list = (Array.isArray(raw) ? raw : [])
    .slice(0, 100)
    .flatMap((o) =>
      Array.isArray(obj(o).options) ? (obj(o).options as unknown[]).slice(0, 100) : [o]
    );
  const models = new Set<string>();
  for (const row of list) {
    const id = modelName.safeParse(config ? obj(row).value : obj(row).modelId);
    if (id.success && models.size < 100) models.add(id.data);
  }
  const current = str(config?.currentValue ?? legacy.currentModelId);
  const version = str(info?.version);
  return {
    version:
      /^v?\d+(?:\.\d+){1,4}(?:[+-][a-z\d.-]+)?$/i.test(version) && version.length <= 64
        ? version
        : '',
    models: [...models],
    current: models.has(current) ? current : '',
    images: obj(caps.promptCapabilities).image === true,
    http: obj(caps.mcpCapabilities).http === true,
    ...(config ? { modelConfig: str(config.id) } : {})
  };
}

function stamp(path: string) {
  const s = statSync(path, { bigint: true });
  if (
    !s.isFile() ||
    !s.size ||
    s.size > 2_147_483_648n ||
    (process.platform !== 'win32' &&
      ((s.mode & 2n) !== 0n || (s.uid !== 0n && Number(s.uid) !== process.getuid?.())))
  )
    throw Error('Invalid installed program');
  return [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(':');
}

async function pinFile(file: string) {
  const path = await realpath(file);
  const first = stamp(path);
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  if (stamp(path) !== first) throw Error('Changed during review');
  return { path, stamp: first, hash: hash.digest('hex') };
}

export async function pinLaunch(input: AcpSpec): Promise<AcpLaunch> {
  const value = spec.parse(input);
  if (value.preset === 'muse' && process.platform === 'win32')
    throw Error('Muse needs a login outside the Windows sandbox.');
  if (value.preset) {
    const found = (await detectAcp()).find((p) => p.preset === value.preset);
    if (
      !found ||
      found.name !== value.name ||
      found.binary !== value.binary ||
      JSON.stringify(found.args) !== JSON.stringify(value.args)
    )
      throw Error('Preset changed.');
  }
  await access(value.binary, constants.X_OK);
  const executable = await pinFile(value.binary);
  if (
    /(?:^|[\\/])(?:sh|bash|zsh|ksh|fish|dash|env|cmd|powershell|pwsh|wscript|cscript|mshta|rundll32|regsvr32)(?:\.exe)?$/i.test(
      executable.path
    )
  )
    throw Error('Choose an ACP executable.');
  const pins = [executable];
  const args = [...value.args];
  // If a user chose a JS runtime and a fixed script, pin both.
  if (args[0] && isAbsolute(args[0]) && /\.[cm]?js$/i.test(args[0])) {
    if (process.platform === 'win32') throw Error('Use a standalone ACP executable.');
    const script = await pinFile(args[0]);
    pins.push(script);
    args[0] = script.path;
  }
  return launch.parse({ ...value, binary: executable.path, args, pins });
}

export function sessionFolder(program: AcpLaunch, scratch: string, worktree?: string) {
  return checkedMuse(program) ? museWorkspace(scratch) : (worktree ?? scratch);
}

export function unchanged(program: AcpLaunch) {
  return (
    program.pins[0].path === program.binary && program.pins.every((p) => stamp(p.path) === p.stamp)
  );
}

export function programChanged(program: AcpLaunch) {
  try {
    return !unchanged(program);
  } catch {
    return true;
  }
}

export async function repinLaunch(
  existing: Registration
): Promise<{ program: AcpLaunch; changed: boolean }> {
  try {
    await verifyLaunch(existing);
    return { program: existing, changed: false };
  } catch {
    // Re-hash an updated binary at the reviewed path or matching preset for user re-review.
    let nextBinary = existing.binary;
    let nextArgs = [...existing.args];
    if (existing.preset) {
      const found = (await detectAcp()).find((p) => p.preset === existing.preset && p.binary);
      if (found) {
        nextBinary = found.binary;
        nextArgs = [...found.args];
      }
    }
    const updated = await pinLaunch({
      ...(existing.preset ? { preset: existing.preset } : {}),
      name: existing.name,
      binary: nextBinary,
      args: nextArgs,
      ...(existing.badge ? { badge: existing.badge } : {})
    });
    await verifyLaunch(updated);
    return { program: updated, changed: true };
  }
}

export async function verifyLaunch(program: AcpLaunch) {
  const muse = checkedMuse(program);
  if (macKiro(program) || (muse && process.platform === 'darwin')) {
    // An executable with the same name on PATH must not receive a login.
    const signed = await runTool(
      '/usr/bin/codesign',
      [
        '--verify',
        '--strict',
        muse
          ? '-R=anchor apple generic and (identifier "muse-arm64" or identifier "muse-x86_64") and certificate leaf[subject.OU] = "V9WTTPBFK9"'
          : '-R=anchor apple generic and identifier "kiro-cli-chat" and certificate leaf[subject.OU] = "94KV3E626L"',
        program.binary
      ],
      {
        cwd: '/',
        env: { PATH: '/usr/bin:/bin', HOME: '/var/empty' },
        timeoutMs: 10000,
        maxBuffer: 4096
      }
    );
    if (!signed.ok) throw Error('Could not verify ACP program.');
  }
  if (!unchanged(program)) throw Error('Test this agent again.');
  for (const pin of program.pins) {
    if ((await pinFile(pin.path)).hash !== pin.hash) throw Error('Agent changed.');
  }
}

export async function registrations() {
  if (!enabled()) return [];
  const mem = await memory();
  const rows = await mem.db.query<{ value: unknown }>(
    "select value from settings where key like 'acp-profile:%' order by key limit 32"
  );
  return rows.rows.flatMap((r) => {
    const item = entry.safeParse(r.value);
    return item.success ? [item.data] : [];
  });
}

export async function acpProfiles() {
  return (await registrations()).map((r) => {
    const agent = asAgent(r.id);
    return { agent, id: profileId(agent), label: r.name };
  });
}
export async function registration(id?: string) {
  if (!enabled() || !z.uuid().safeParse(id).success) return;
  const value = entry.safeParse(await (await memory()).getSetting<unknown>(key(id!)));
  if (value.success && value.data.id === id) return value.data;
}
export const managedTools = (connection: AcpConnection, os = process.platform) =>
  os === 'win32' ? connection.stdio === true : connection.http || connection.stdio === true;
export async function acpModels(id?: string) {
  const data = (await registration(id))?.connection;
  const models: ModelOption[] = (data?.models ?? []).map((id) => ({
    id,
    efforts: [],
    defaultEffort: ''
  }));
  return {
    models,
    chatOnly: !data || !managedTools(data),
    inherited: { model: data?.current ?? '', effort: '' }
  };
}

const running = new Map<string, AbortController>();
export function agentSignal(id: string) {
  if (!running.has(id)) running.set(id, new AbortController());
  return running.get(id)!.signal;
}
export async function disconnect(id: string) {
  if (!enabled() || !z.uuid().safeParse(id).success) throw Error();
  await (await memory()).db.query('delete from settings where key=$1', [key(id)]);
  running.get(id)?.abort();
  running.delete(id);
}
export async function saveRegistration(program: AcpLaunch, details: AcpConnection) {
  if (!enabled()) throw Error();
  const list = await registrations();
  if (list.length >= 32 || list.some((s) => s.name.toLowerCase() === program.name.toLowerCase()))
    throw Error('Name already in use.');
  const item = entry.parse({ ...program, id: randomUUID(), connection: details });
  await (await memory()).setSetting(key(item.id), item);
}
export async function updateRegistration(id: string, program: AcpLaunch, details: AcpConnection) {
  if (!enabled() || !z.uuid().safeParse(id).success) throw Error();
  const item = entry.parse({ ...program, id, connection: details });
  await (await memory()).setSetting(key(id), item);
}
