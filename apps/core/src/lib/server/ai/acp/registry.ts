import { createHash, randomUUID } from 'node:crypto';
import { constants, createReadStream, statSync } from 'node:fs';
import { access, realpath } from 'node:fs/promises';
import { basename, delimiter, isAbsolute } from 'node:path';
import { z } from 'zod';
import { memory } from '@uuli/memory';
import { findTool, run as runTool } from '@uuli/platform';
import { profileId } from '../../mcp-grants.ts';
import { accountDesktop, macDesktop } from '../../homes.ts';
import { acpMark } from '../../../chats/provider-marks.ts';
import type { ModelOption } from '../../../chats/models.ts';
import { ACP_PROFILE } from './attribution.ts';
import { checkedMuse, museProgram, museWorkspace } from './muse.ts';
import { ACP_PRESET_IDS, ACP_PRESETS, kiroMacArgs, presetCategory } from './presets.ts';
import { windowsHelper } from './windows.ts';
import { modelLabel, effortId } from '../../../chats/models.ts';
import { obj, str, type Row } from './acp-protocol.ts';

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
  return presetCategory(program.preset);
}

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
  preset: z.enum(ACP_PRESET_IDS).optional(),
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
  labels: z
    .array(z.tuple([modelName, z.string().max(100)]))
    .max(100)
    .optional(),
  reasoning: z
    .strictObject({
      id: modelName,
      values: z.array(z.string().refine((v) => !!effortId(v))).max(32),
      current: z.string().max(40)
    })
    .optional(),
  modelConfig: modelName.optional()
});
const entry = launch.extend({ id: z.uuid(), connection });
export type AcpLaunch = z.infer<typeof launch>;
export type AcpSpec = z.infer<typeof spec>;
export type AcpConnection = z.infer<typeof connection>;
export type Registration = z.infer<typeof entry>;
const key = (id: string) => ACP_PROFILE + id;
export const asAgent = (id: string) => ({ cli: 'acp' as const, profileDir: id });

export async function detectAcp() {
  if (!enabled()) return [];
  const dirs = (process.env.PATH ?? '').split(delimiter).filter((dir) => isAbsolute(dir));
  return ACP_PRESETS.map((manifest) => {
    const candidate =
      manifest.id === 'muse'
        ? { file: museProgram(dirs) ?? '', args: [] }
        : findTool(manifest.id, dirs);
    // Windows isolates a single reviewed .exe. Never run a .cmd or npm shim.
    const tool = process.platform === 'win32' && candidate?.args.length ? null : candidate;
    return {
      name: manifest.label,
      binary: tool?.file ?? '',
      args: [...(tool?.args ?? []), ...manifest.args(process.platform)],
      preset: manifest.id
    };
  });
}

// A preset is an installed command line, never proof of compatible protocol support.
export function capabilities(info: Row | undefined, caps: Row, session: Row): AcpConnection {
  const options = Array.isArray(session.configOptions) ? session.configOptions.map(obj) : [];
  const config = options.find(
    (o) =>
      (o.category === 'model' || (!o.category && o.id === 'model')) &&
      o.type === 'select' &&
      modelName.safeParse(o.id).success
  );
  const reasoning = options.find(
    (o) =>
      o.type === 'select' &&
      modelName.safeParse(o.id).success &&
      o.id !== config?.id &&
      (o.category === 'thought_level' ||
        o.category === 'reasoning' ||
        o.category === 'reasoning_effort' ||
        ((!o.category || o.category === 'other') &&
          /^(?:thought[_-]?level|(?:reasoning[_-]?)?effort|reasoning[_-]?level)$/i.test(str(o.id))))
  );
  const values = [
    ...new Set(
      (Array.isArray(reasoning?.options) ? reasoning.options : [])
        .slice(0, 100)
        .flatMap((o) =>
          Array.isArray(obj(o).options) ? (obj(o).options as unknown[]).slice(0, 32) : [o]
        )
        .map((o) => effortId(obj(o).value))
        .filter((v) => v && v !== 'persistent')
    )
  ].slice(0, 32);
  const level = effortId(reasoning?.currentValue);
  const labels: [string, string][] = [];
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
    if (id.success && models.size < 100 && !models.has(id.data)) {
      models.add(id.data);
      const label = modelLabel(obj(row).name);
      if (label) labels.push([id.data, label]);
    }
  }
  const current = str(config?.currentValue ?? legacy.currentModelId);
  const version = str(info?.version);
  return {
    version:
      /^v?\d+(?:\.\d+){1,4}(?:[+-][a-z\d.-]+)?$/i.test(version) && version.length <= 64
        ? version
        : '',
    models: [...models],
    ...(labels.length ? { labels } : {}),
    ...(reasoning && values.length
      ? {
          reasoning: { id: str(reasoning.id), values, current: values.includes(level) ? level : '' }
        }
      : {}),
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

export class AcpBinaryChangedError extends Error {
  constructor(message = 'Test this agent again.') {
    super(message);
    this.name = 'AcpBinaryChangedError';
  }
}

export async function verifyLaunch(program: AcpLaunch) {
  const muse = checkedMuse(program);
  if (programChanged(program)) throw new AcpBinaryChangedError('Test this agent again.');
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
  for (const pin of program.pins) {
    if ((await pinFile(pin.path)).hash !== pin.hash)
      throw new AcpBinaryChangedError('Agent changed.');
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
    const mark = r.preset
      ? acpMark(r.preset)
      : (acpMark(r.name) ?? acpMark(basename(r.binary).replace(/\.(exe|cmd)$/i, '')));
    return { agent, id: profileId(agent), label: r.name, mark };
  });
}
export async function registration(id?: string) {
  if (!enabled() || !z.uuid().safeParse(id).success) return;
  const value = entry.safeParse(await (await memory()).getSetting<unknown>(key(id!)));
  if (value.success && value.data.id === id) return value.data;
}
export const managedTools = (connection: AcpConnection, os = process.platform) =>
  os === 'win32' ? connection.stdio === true : connection.http || connection.stdio === true;
// Only the model fields may drift. Never restore a disconnected agent or change
// a launch pin, transport, image capability or tool grant from a session update.
export async function cacheAcpModels(original: Registration, live: AcpConnection) {
  const { models, labels, reasoning, modelConfig, current } = live;
  const connection = { ...original.connection, models, labels, reasoning, modelConfig, current };
  await (
    await memory()
  ).db.query(
    "update settings set value=jsonb_set(value,'{connection}',$2::jsonb) where key=$1 and value=$3::jsonb",
    [key(original.id), JSON.stringify(connection), JSON.stringify(original)]
  );
}

export async function acpModels(id?: string) {
  const data = (await registration(id))?.connection;
  const labels = new Map(data?.labels);
  const models: ModelOption[] = (data?.models ?? []).map((id) => ({
    id,
    ...(labels.has(id) ? { label: labels.get(id) } : {}),
    efforts: data?.reasoning?.values ?? [],
    defaultEffort: data?.reasoning?.current ?? ''
  }));
  return {
    models,
    ...(!data?.current && data?.reasoning ? { defaultReasoning: data.reasoning.values } : {}),
    chatOnly: !data || !managedTools(data),
    inherited: { model: data?.current ?? '', effort: data?.reasoning?.current ?? '' }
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
