import { desktopBoxAvailable } from './desktop-box.ts';
import {
  existsSync,
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync
} from 'node:fs';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import { memory } from '@uuli/memory';
import type { AccessChoice } from '@uuli/contract';
import {
  browsers,
  dependencyCommands,
  environmentPath,
  examplePath,
  appVariable,
  privateVariable,
  asSetup,
  launchScope,
  setupProblem,
  type Launch,
  type SavedSetup,
  type PreviewService,
  type ProjectOptions
} from '../../chats/development.ts';
import type { FolderDefaults } from '../../chats/models.ts';
import { context, credentials, readBoundSecret, resolveCredential } from '../credentials.ts';
import { logApproval } from '../approval-history.ts';
import { folderKey, projectKey } from '../folder-defaults.ts';
import { macCommandsAvailable } from './mac-command.ts';
import { addable } from './write-scope.ts';
import { linked } from './worktree.ts';
import { titlesOnlyAt } from './scope.ts';
import { repositoryDefaults } from '../repo-config.ts';

import { projectPreview, previewSession, projectDeveloper } from './preview-session.ts';
import type { Session } from './session.ts';
import type { LiveTurn } from './turn.ts';

const unique = (v: unknown, valid: (name: string) => boolean): v is string[] =>
  Array.isArray(v) &&
  new Set(v).size === v.length &&
  v.every((s) => typeof s === 'string' && valid(s));

const keys = (obj: unknown, allowed: string[]) =>
  !!obj &&
  typeof obj === 'object' &&
  !Array.isArray(obj) &&
  Object.keys(obj).every((k) => allowed.includes(k));
function validService(d: PreviewService, developer: boolean) {
  return (
    keys(d, [
      'name',
      'port',
      'command',
      'files',
      'credentials',
      'internet',
      'readinessPath',
      'acceptedStatuses',
      'launchUrl'
    ]) &&
    (d.readinessPath === undefined || typeof d.readinessPath === 'string') &&
    (d.launchUrl === undefined || typeof d.launchUrl === 'string') &&
    (d.internet === undefined || typeof d.internet === 'boolean') &&
    typeof d.name === 'string' &&
    typeof d.command === 'string' &&
    d.command.length <= 300 &&
    d.command.trim() !== '' &&
    unique(d.files, environmentPath) &&
    unique(d.credentials, (id) => /^[a-f0-9-]{36}$/.test(id))
  );
}
export function validDevelopment(d: SavedSetup, developer = false) {
  if (!d || typeof d !== 'object') return false;
  if (
    'launches' in d
      ? !keys(d, ['launches'])
      : !keys(d, ['install', 'browser', 'port', 'command', 'files', 'credentials']) ||
        !Number.isInteger(d.port)
  )
    return false;
  const setup = asSetup(d);
  return (
    Array.isArray(setup.launches) &&
    setup.launches.every(
      (l) =>
        keys(l, ['name', 'install', 'browser', 'services', 'target', 'access', 'trusted']) &&
        (l.trusted === undefined || typeof l.trusted === 'boolean') &&
        (l.access === undefined ||
          l.access === 'ask' ||
          l.access === 'session' ||
          l.access === 'always') &&
        typeof l.name === 'string' &&
        dependencyCommands.includes(l.install) &&
        browsers.includes(l.browser) &&
        Array.isArray(l.services) &&
        l.services.every((service) => validService(service, developer))
    ) &&
    !setupProblem(setup)
  );
}

// Only inspect names in the user-selected source project. Never follow links into another checkout.
export function fileAt(root: string, name: string) {
  if (!environmentPath(name)) throw new Error('Invalid environment path');
  const path = join(root, name);
  let dir = root;
  for (const segment of name.split('/').slice(0, -1)) {
    dir = join(dir, segment);
    if (!lstatSync(dir).isDirectory() || existsSync(join(dir, '.git')))
      throw new Error('Invalid source');
  }
  const info = lstatSync(path);
  if (!info.isFile() || info.nlink !== 1 || info.size > 65536 || realpathSync(path) !== path)
    throw new Error('Unsafe environment path');
  return { path, info };
}
export function discover(root: string) {
  const queue = [''];
  const files: string[] = [];
  let budget = 320;
  while (queue.length && --budget > 0) {
    const rel = queue.shift()!;
    const dir = join(root, rel);
    try {
      if (realpathSync(dir) !== dir) continue;
      const entries = readdirSync(dir, { withFileTypes: true });
      if (rel && entries.some((e) => e.name === '.git')) continue;
      for (const entry of entries) {
        const path = join(rel, entry.name);
        if (
          entry.isDirectory() &&
          !['node_modules', 'vendor', 'dist', 'build', 'coverage', 'target'].includes(entry.name) &&
          /^[a-zA-Z0-9_][\w.-]*$/.test(entry.name) &&
          path.split('/').length <= 6 &&
          queue.length < 320
        )
          queue.push(path);
        if (entry.isFile() && environmentPath(path)) {
          try {
            fileAt(root, path);
            files.push(path);
          } catch {
            continue;
          }
        }
      }
    } catch {
      continue;
    }
  }
  return { files: files.sort(), truncated: !!queue.length };
}

// Suggestions are names, never script bodies. Do not execute tooling or follow project links.
function manifest(root: string):
  | {
      scripts?: Record<string, unknown>;
      packageManager?: string;
      workspaces?: string[] | { packages?: string[] };
    }
  | undefined {
  try {
    const path = join(root, 'package.json');
    if (realpathSync(path) !== path || !lstatSync(path).isFile()) return;
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const st = fstatSync(fd);
      if (!st.isFile() || st.nlink !== 1 || st.size > 524288 || realpathSync(path) !== path) return;
      return JSON.parse(readFileSync(fd, 'utf8'));
    } finally {
      closeSync(fd);
    }
  } catch {
    return;
  }
}
// Suggest only fixed commands. Never interpolate a script or version from the project.
export async function suggestedSetup(project: string) {
  const access = await (await memory()).getSetting<AccessChoice>('access');
  if (!macCommandsAvailable() || !access?.liveReads || !access.liveWrites || access.privateMode)
    return {};
  const selected = addable(project, access);
  if (!selected.ok || selected.kind !== 'code') return {};
  const root = selected.path;
  const present = (name: string) =>
    lstatSync(join(root, name), { throwIfNoEntry: false })?.isFile();
  const pkg = manifest(root);
  const manager =
    typeof pkg?.packageManager === 'string'
      ? /^(npm|pnpm|yarn|bun)@/.exec(pkg.packageManager)?.[1]
      : undefined;
  const tool =
    manager ??
    (present('pnpm-lock.yaml')
      ? 'pnpm'
      : present('bun.lock') || present('bun.lockb')
        ? 'bun'
        : present('yarn.lock')
          ? 'yarn'
          : 'npm');
  return {
    command: pkg
      ? tool === 'npm' && present('package-lock.json')
        ? 'npm ci'
        : tool + ' install'
      : undefined,
    cargoTarget: present('Cargo.toml') ? 'target' : undefined
  };
}

// Pass the lease to Vite even when package.json omits a port.
// Never interpolate the project's script text into the shell.
export function viteScript(root: string, command: string) {
  const match = /^(npm|pnpm|bun|yarn) (?:run )?(dev|preview)$/.exec(command.trim());
  if (!match) return;
  const script = manifest(root)?.scripts?.[match[2]];
  if (typeof script === 'string' && /^vite(?: (?:dev|serve|preview))?$/.test(script.trim()))
    return match[1];
}

export function projectScripts(root: string, inherited?: string): string[] {
  const { scripts, packageManager } = manifest(root) ?? {};

  if (!scripts || typeof scripts !== 'object' || Array.isArray(scripts)) return [];
  const manager =
    typeof packageManager === 'string'
      ? /^(npm|pnpm|yarn|bun)@/.exec(packageManager)?.[1]
      : undefined;
  const tool =
    manager ??
    inherited ??
    (existsSync(join(root, 'pnpm-lock.yaml'))
      ? 'pnpm'
      : existsSync(join(root, 'yarn.lock'))
        ? 'yarn'
        : existsSync(join(root, 'bun.lock'))
          ? 'bun'
          : 'npm');
  return Object.keys(scripts)
    .filter(
      (name) =>
        typeof scripts[name] === 'string' &&
        /^(dev|start|serve|preview)(:[\w-]+)?$/.test(name) &&
        name.length <= 80
    )
    .sort()
    .map((name) => tool + ' run ' + name);
}
// Only literal directories or a final star, one level at a time, under this root.
export function workspaceScripts(root: string) {
  const info = manifest(root);
  const list = Array.isArray(info?.workspaces) ? info.workspaces : info?.workspaces?.packages;
  if (!Array.isArray(list)) return [];
  const manager =
    typeof info?.packageManager === 'string'
      ? /^(npm|pnpm|yarn|bun)@/.exec(info.packageManager)?.[1]
      : undefined;
  const tool =
    manager ??
    ['pnpm', 'yarn', 'bun'].find((m) =>
      existsSync(join(root, m === 'pnpm' ? 'pnpm-lock.yaml' : m + '.lock'))
    ) ??
    'npm';
  const paths = new Set<string>();
  for (const glob of list.slice(0, 100)) {
    if (
      typeof glob !== 'string' ||
      !/^([\w@-]+\/){0,5}([\w@-]+|\*)$/.test(glob) ||
      glob.includes('node_modules') ||
      glob.length > 200
    )
      continue;
    try {
      const wildcard = glob.endsWith('*');
      const prefix = wildcard ? glob.slice(0, -1) : glob;
      let dir = root;
      for (const part of prefix.split('/').filter(Boolean)) {
        dir = join(dir, part);
        if (!lstatSync(dir).isDirectory() || realpathSync(dir) !== dir) throw Error();
      }
      const choices = wildcard
        ? readdirSync(dir, { withFileTypes: true })
            .filter((e) => e.isDirectory() && /^[\w@-]+$/.test(e.name) && e.name !== 'node_modules')
            .map((e) => prefix + e.name)
        : [prefix];
      for (const path of choices) {
        if (paths.size >= 250) break;
        paths.add(path);
      }
    } catch {
      continue;
    }
  }
  return [...paths]
    .sort()
    .flatMap((path) =>
      projectScripts(join(root, path), tool).map((cmd) => 'cd ' + path + ' && ' + cmd)
    );
}
export async function projectOptions(
  folder: string,
  project: string,
  suggest = false,
  developer = false,
  checkout?: Session
): Promise<ProjectOptions | null> {
  if (!macCommandsAvailable() || typeof project !== 'string' || !project) return null;
  const access = await (await memory()).getSetting<AccessChoice>('access');
  if (!access?.liveReads || !access.liveWrites || access.privateMode) return null;
  const root = addable(project, access);
  if (!root.ok || root.kind !== 'code') return null;
  const rows = (await credentials()).filter(
    (r) =>
      r.keychain &&
      r.service === 'preview' &&
      r.folder === folder &&
      !!r.target &&
      privateVariable(r.target)
  );
  // Inspect the code the team will actually launch. Keep bindings and
  // private file discovery tied to the folder's saved source.
  const tree = checkout?.worktree;
  const scriptsAt =
    tree && tree.source === root.path && tree.folder === checkout?.folder && linked(tree)
      ? tree.folder
      : root.path;
  return {
    ...discover(root.path),
    ...(suggest ? { scripts: [...projectScripts(scriptsAt), ...workspaceScripts(scriptsAt)] } : {}),
    credentials: rows.map((r) => ({ id: r.id, label: r.label, variable: r.target! }))
  };
}

// A folder configuration applies at launch only to this exact project and folder.
// A change of source, folder or credential invalidates pending approval.
export async function developmentFor(session: Session, name?: string, draft?: Launch) {
  const tree = session.worktree;
  const guest = desktopBoxAvailable();
  if (!tree && (!projectPreview(session) || draft || !(await previewSession(session)))) return;
  if ((!macCommandsAvailable() && !guest) || (guest && draft)) return;
  const mem = await memory();
  const selected = await mem.getSetting<string>(projectKey(session.chat));
  if (!selected) return;
  let ctx = await context(session.chat);
  if (!ctx) return;
  const access = await mem.getSetting<AccessChoice>('access');
  if (!access?.liveReads || !access.liveWrites || access.privateMode) return;
  const root = addable(selected, access);
  if (!root.ok || root.kind !== 'code' || root.path !== (tree?.source ?? session.folder)) return;
  const folder = ctx.path[0]?.id;
  let defaults = folder ? await mem.getSetting<FolderDefaults>(folderKey(folder)) : undefined;
  // Worker grants bind the absolute source. Folder settings store the same
  // root in display form. Only accept this pair after validating the checkout.
  const project =
    selected === root.path && defaults?.project === root.shown ? root.shown : selected;
  // Project defaults have their own identity and no credential grants. Never let a
  // draft or a stale sidebar folder adopt the project's saved permission scope.
  if (
    !draft &&
    (!defaults?.development || defaults.project !== project) &&
    !titlesOnlyAt(root.path, access)
  ) {
    const repo = await repositoryDefaults(project, root.path);
    if (repo) {
      const { id } = repo;
      ctx = { ...ctx, path: [{ id, name: 'Repository' }], stamp: ctx.stamp + '/' + id };
      defaults = repo.defaults;
    }
  }
  if (!ctx.path.length) return;
  const saved = defaults?.development;
  const developer = !tree
    ? !!(await projectDeveloper(session))
    : !!(session.preset?.native && session.preset.native.developer);
  if (
    draft &&
    (draft.trusted || draft.access !== 'ask' || (saved && !validDevelopment(saved, developer)))
  )
    return;
  const config = draft ? { launches: [...(saved ? asSetup(saved).launches : []), draft] } : saved;
  if (!config || !defaults || defaults.project !== project || !validDevelopment(config, developer))
    return;
  if (tree && (defaults.isolated !== true || tree.folder !== session.folder || !linked(tree)))
    return;
  const { launches } = asSetup(config);
  const launch =
    name === undefined
      ? launches[0]
      : launches.find((l) => l.name.toLowerCase() === name.toLowerCase());
  if (!launch || (!tree && launch.trusted && !developer)) return;
  // No authority for trusted setup, networking or file/secret injection on guests.
  if (
    guest &&
    (launch.trusted ||
      launch.install ||
      (launch.browser && launch.browser !== 'Default') ||
      launch.services.some((s) => !s.port || s.internet || s.files.length || s.credentials.length))
  )
    return;
  return {
    launch,
    draft,
    defaults,
    launches,
    config,
    project,
    root: root.path,
    ctx,
    stamp: JSON.stringify([
      ctx.stamp,
      project,
      launchScope(launch),
      launch.browser,
      launch.target,
      launch.access
    ])
  };
}
// A saved setup command is only needed on a fresh checkout. A preview-only
// capability never installs packages, even if the directory disappears later.
export function needsSetup(folder: string, launch: Launch) {
  return !!launch.install && !existsSync(join(folder, 'node_modules'));
}

export type Environment = NonNullable<Awaited<ReturnType<typeof developmentFor>>>;
export const needsReview = (d: Pick<PreviewService, 'files' | 'credentials'>) =>
  d.credentials.length > 0 || d.files.some((f) => !examplePath(f));

export function loadVariables(root: string, files: string[]) {
  const vars: Record<string, string> = Object.create(null);
  let bytes = 0;
  for (const name of files) {
    const { path, info } = fileAt(root, name);
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const st = fstatSync(fd);
      if (
        !st.isFile() ||
        st.nlink !== 1 ||
        st.ino !== info.ino ||
        st.dev !== info.dev ||
        st.size > 65536 ||
        realpathSync(path) !== path
      )
        throw new Error('File changed');
      const text = readFileSync(fd, 'utf8');
      bytes += Buffer.byteLength(text);
      if (bytes > 131072 || text.includes('\0')) throw new Error('Invalid settings');
      for (const [k, v] of Object.entries(parseEnv(text))) {
        if (typeof v !== 'string' || !appVariable(k)) throw new Error('Reserved runtime variable');
        if (Object.hasOwn(vars, k) && vars[k] !== v) throw new Error('Conflicting variable');
        vars[k] = v;
      }
    } finally {
      closeSync(fd);
    }
  }
  return vars;
}

export async function currentBindings(env: Environment, service: PreviewService) {
  if (!service.credentials.length) return [];
  const rows = await credentials();
  return service.credentials.map((id) => {
    const row = rows.find((r) => r.id === id);
    if (
      !row?.keychain ||
      row.service !== 'preview' ||
      row.folder !== env.ctx.path[0].id ||
      !row.target ||
      !privateVariable(row.target) ||
      resolveCredential(rows, 'preview', env.ctx, row.target)?.id !== id
    )
      throw new Error('Access changed');
    return row;
  });
}

export async function serverVariables(turn: LiveTurn, env: Environment, service: PreviewService) {
  const s = turn.write?.session;
  if (
    !s ||
    s.chat !== turn.chat ||
    (await developmentFor(s, env.launch.name, env.draft))?.stamp !== env.stamp
  )
    throw new Error('Project changed');
  // Native files must stay app-local. Only templates for one app use the legacy process environment.
  const vars = loadVariables(env.root, service.files.filter(examplePath));
  if (service.credentials.length) {
    if (
      !turn.write?.credentialSignal ||
      turn.write.credentialSignal.aborted ||
      s.connectors === false
    )
      throw new Error('Credentials disabled');
    for (const row of await currentBindings(env, service)) {
      if (!(await logApproval(s.chat, 'credential:preview', 'allowed', 'once', turn.agent)))
        throw new Error('Audit failed');
      const secret = await readBoundSecret(row);
      if (!secret) throw new Error('Missing variable');
      vars[row.target!] = secret;
    }
    await currentBindings(env, service);
    if (turn.write.credentialSignal.aborted) throw new Error('Access changed');
  }
  return vars;
}
