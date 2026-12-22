import { cliTarget } from '../../credentials.ts';
import { parse as parseToml } from 'smol-toml';
import { createHash } from 'node:crypto';
import { lstatSync, realpathSync, statSync, existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative } from 'node:path';
import type { AccessChoice } from '@uuli/contract';
import { memory } from '@uuli/memory';
import { actionSpec, requestedAction, type ActionInput } from '../../cli-actions.ts';
import { accountVariable, cliOverrides } from '../../credentials.ts';
import { chatChoiceKey } from '../chat-models.ts';
import type { FolderDefaults } from '../../chats/models.ts';
import type { LinkedPull } from '../../chats/resources.ts';
import { context, credentials } from '../credentials.ts';
import { folderKey, projectKey } from '../folder-defaults.ts';
import { addable } from './write-scope.ts';
import { linked } from './worktree.ts';
import type { LiveTurn } from './turn.ts';

export function executablePin(file: string, root?: string) {
  try {
    const path = realpathSync(file);
    const info = statSync(path);
    if (
      !isAbsolute(file) ||
      !info.isFile() ||
      !(info.mode & 0o111) ||
      (root !== undefined &&
        (!relative(root, path).startsWith('../') || !relative(root, file).startsWith('../')))
    )
      return '';
    return JSON.stringify([path, info.ino, info.birthtimeMs, info.size, info.ctimeMs]);
  } catch {
    return '';
  }
}

// Only the source checkout can supply a local CLI. A linked worktree has a .git file.
// Directory redirects are ambiguous. A linked executable must stay in the source
// checkout and package shims must remain inside the same dependency tree.
export function projectToolPin(file: string, root: string) {
  try {
    if (
      !file.startsWith(root + '/') ||
      !lstatSync(join(root, '.git')).isDirectory() ||
      realpathSync(dirname(file)) !== dirname(file)
    )
      return '';
    const target = realpathSync(file);
    const modules = file.indexOf('/node_modules/', root.length);
    const boundary = modules < 0 ? root : file.slice(0, modules) + '/node_modules';
    if (
      !target.startsWith(boundary + '/') ||
      [file, target].some((path) =>
        relative(root, path)
          .split('/')
          .some((p) => /^([.]git|[.]env(?:[.].*)?|[.]dev[.]vars(?:[.].*)?)$/i.test(p))
      )
    )
      return '';
    const pin = executablePin(file);
    return pin ? createHash('sha256').update(pin).digest('hex') : '';
  } catch {
    return '';
  }
}

export async function projectRoot(folder: string, project: string) {
  const mem = await memory();
  const defaults = await mem.getSetting<FolderDefaults>(folderKey(folder));
  if (!project || defaults?.project !== project || defaults.connectors === false) return;
  const root = addable(project, await mem.getSetting<AccessChoice>('access'));
  if (root.ok && root.kind === 'code') return root.path;
}

// Treat config as data. Unknown formats, redirects and conflicting account IDs
// must go through the ordinary one-command review.
function accountMatches(name: string, bytes: Buffer, id: string) {
  const text = bytes.toString('utf8');
  const config = name.endsWith('.toml')
    ? parseToml(text)
    : JSON.parse(
        text
          .replace(/"(?:\\.|[^"\\])*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (token) =>
            token.startsWith('"') ? token : ' '
          )
          .replace(/"(?:\\.|[^"\\])*"|,(?=\s*[}\]])/g, (token) => (token === ',' ? '' : token))
      );
  return (
    !!config &&
    typeof config === 'object' &&
    !Array.isArray(config) &&
    (config.account_id === undefined ||
      (typeof config.account_id === 'string' &&
        createHash('sha256').update(config.account_id).digest('hex') === id))
  );
}

// Pin both the source checkout and the installed executable. An isolated tree
// must carry the same deployment configuration as the one the user reviewed.
export function actionPin(
  root: string,
  checkout: string,
  target: string,
  input: ActionInput,
  account?: string
) {
  try {
    if (accountVariable(target) && !account) return;
    const spec = actionSpec(target, input);
    const file = cliTarget(target)[0];
    const executable = executablePin(file, root);
    const dir = join(checkout, input.directory);
    if (!spec || !executable || realpathSync(dir) !== dir || !statSync(dir).isDirectory()) return;
    const info = statSync(root);
    const hash = createHash('sha256').update(
      JSON.stringify([
        root,
        info.ino,
        info.birthtimeMs,
        executable,
        target,
        account,
        input.directory,
        spec.args
      ])
    );
    if (input.kind !== 'read') {
      const names = file.endsWith('/wrangler')
        ? ['wrangler.toml', 'wrangler.json', 'wrangler.jsonc']
        : ['vercel.json', 'vercel.ts'];
      let count = 0;
      for (const name of names) {
        const path = join(dir, name);
        if (!existsSync(path)) continue;
        const stat = statSync(path);
        if (!stat.isFile() || stat.size > 1024 * 1024 || realpathSync(path) !== path) return;
        const bytes = readFileSync(path);
        if (
          file.endsWith('/wrangler') &&
          (!account ||
            existsSync(join(dir, '.wrangler/deploy/config.json')) ||
            !accountMatches(name, bytes, account))
        )
          return;
        hash.update(name).update(createHash('sha256').update(bytes).digest());
        count++;
      }
      if (file.endsWith('/wrangler') && count !== 1) return;
    }
    return hash.digest('hex');
  } catch {
    return;
  }
}

export async function folderCommand(turn: LiveTurn) {
  const work = turn.write;
  const s = work?.session;
  if (
    !s ||
    turn.mode !== 'auto' ||
    !work.directCliRequest ||
    !work.cliSignal ||
    work.cliSignal.aborted ||
    turn.closed ||
    turn.signal.aborted ||
    turn.chat !== s.chat ||
    s.connectors === false
  )
    return;
  const ctx = await context(s.chat);
  const folder = ctx?.path[0]?.id;
  if (!folder || !ctx) return;
  const mem = await memory();
  const choice = await mem.getSetting<{ mode?: string }>(chatChoiceKey(s.chat));
  if (choice?.mode !== 'auto') return;
  const project = await mem.getSetting<string>(projectKey(s.chat));
  if (!project) return;
  const root = await projectRoot(folder, project);
  if (
    !root ||
    root !== (s.worktree?.source ?? s.folder) ||
    (s.worktree && (s.worktree.folder !== s.folder || !linked(s.worktree)))
  )
    return;
  const pulls = await mem.getSetting<Record<string, LinkedPull>>('linked-pulls:' + s.chat);
  if (Object.values(pulls ?? {}).some((p) => p.kind === 'checkout')) return;
  const overrides = cliOverrides(
    await credentials(),
    ctx.path.map((p) => p.id),
    s.chat
  );
  const matches = [];
  for (const [executable, rows] of overrides) {
    const [row] = rows;
    if (rows.length !== 1 || row.folder !== folder || !row.keychain || !row.target) continue;
    for (const a of row.actions ?? []) {
      if (a.project !== project || !requestedAction(row.target, a, work.directCliRequest)) continue;
      const spec = actionSpec(row.target, a)!;
      matches.push({ row, a, executable, spec, target: row.target });
    }
  }
  if (matches.length !== 1) return;
  const { row, a, executable, spec, target } = matches[0];
  if (
    !a.pin ||
    actionPin(root, s.folder, target, a, row.accountHash) !== a.pin ||
    (root !== s.folder && actionPin(root, root, target, a, row.accountHash) !== a.pin)
  )
    return;
  return {
    id: a.id,
    credential: row.id,
    kind: a.kind,
    destination: a.destination,
    executable,
    args: spec.args,
    cwd: join(s.folder, a.directory),
    directory: a.directory
  };
}
