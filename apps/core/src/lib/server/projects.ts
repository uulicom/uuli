import { error } from '@sveltejs/kit';
import { memory, type Tx } from '@uuli/memory';
import type { AccessChoice } from '@uuli/contract';
import { createHash } from 'node:crypto';
import { lstat, mkdir, realpath } from 'node:fs/promises';
import { join, basename, isAbsolute } from 'node:path';
import { run } from '@uuli/platform';
import { z } from 'zod';
import { projectSlug, type Project, type ProjectChat } from '../chats/projects.ts';
import { readHome } from './homes.ts';
import { addable } from './live/write-scope.ts';
import { sessionOf } from './live/session.ts';
import {
  projectKey,
  treeKey,
  isolationKey,
  resolvedFolder,
  saveDefaults,
  folderDefaults
} from './folder-defaults.ts';
import { activeChats } from './chats.ts';
import { shownChats } from './chat-privacy.ts';
import { logApproval } from './approval-history.ts';
import { faster, type ChatChoice } from '../chats/models.ts';
import { chatChoiceKey } from './chat-models.ts';
import { saveProjectIcon, collectProjectIcon } from './workflows/identity.ts';
import { approvedRepoConfig } from './repo-config.ts';

const key = (id: string) => 'project-library:' + id;
const idOf = (path: string) =>
  createHash('sha256')
    .update(process.platform === 'win32' ? path.toLowerCase() : path)
    .digest('hex');
const name = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .refine((v) => !/[\p{C}]/u.test(v));
const ref = z.string().min(1).max(120);
const id = z.string().regex(/^[0-9a-f]{64}$/);
const path = z
  .string()
  .min(1)
  .max(4096)
  .refine((v) => (isAbsolute(v) || v.startsWith('~/')) && !/\p{Cc}/u.test(v));
export const projectChange = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('create'), name }),
  z.strictObject({ action: z.literal('import'), paths: z.array(path).min(1).max(50) }),
  z.strictObject({
    action: z.literal('edit'),
    id,
    name: name.optional(),
    pinned: z.boolean().optional(),
    icon: z.string().max(400100).optional()
  }),
  z.strictObject({ action: z.literal('link'), chat: ref, id: id.nullable() }),
  z.strictObject({ action: z.literal('folder'), folder: ref, id }),
  z.strictObject({
    action: z.literal('prepare'),
    chat: ref,
    id,
    proposal: ref,
    code: ref,
    switchToAsk: z.literal(true).optional()
  })
]);
export async function projectAt(value: string) {
  const project = await (await memory()).getSetting<Project>(key(idOf(value)));
  return project?.path === value ? project : undefined;
}
export async function registeredProject(value: string) {
  return !!(await projectAt(value));
}
export async function library() {
  const mem = await memory();
  const data = await mem.db.query<{ value: Project }>(
    "select value from settings where key like 'project-library:%' order by value->>'name'"
  );
  // Opening a chat should not touch every working folder on disk.
  const projects = data.rows.map(({ value }) => value);
  if (projects.length) {
    const icons = await mem.db.query<{ path: string }>(
      "select value->>'project' as path from settings where key like 'folder-defaults:repository-%' and value->'approved'->'config'->>'icon' is not null"
    );
    const paths = new Set(icons.rows.map((r) => r.path));
    await Promise.all(
      projects
        .filter((p) => !p.icon && paths.has(p.path))
        .map(async (p) => {
          p.repoIcon = (await approvedRepoConfig(p.path).catch(() => undefined))?.icon;
        })
    );
  }
  if (!projects.length) return { projects, chats: [], defaults: {} };
  const lookup = new Map(projects.map((p) => [p.path, p.id]));
  const folders = await mem.db.query<{ id: string; path: string }>(
    "select f.id, s.value->>'project' as path from chat_folders f join settings s on s.key='folder-defaults:'||f.id"
  );
  const defaults = Object.fromEntries(
    folders.rows.filter((f) => lookup.has(f.path)).map((f) => [f.id, lookup.get(f.path)])
  );
  const chats = await mem.db.query<
    ProjectChat & { created_at: Date; title_private: boolean | null }
  >(
    `select c.id,c.title,c.folder_id,c.created_at,c.updated_at,c.title_private,p.value->>'id' as project
    from chats c join settings s on s.key='chat-project:'||c.id
    join settings p on p.key like 'project-library:%' and p.value->'path'=s.value
    where c.archived_at is null and coalesce(c.context,'') not like 'handoff:%' order by c.updated_at desc`
  );
  return { projects, chats: await shownChats(chats.rows), defaults };
}

// Only initialize an exclusively created, empty directory. Never inherit Git redirects,
// global templates, signing settings or hooks from another checkout.
export async function createRoot(title: string, access: AccessChoice | null) {
  const home = readHome(),
    slug = projectSlug(title);
  if (!home || !slug) error(400, 'Enter a project name with letters or numbers.');
  let dir = await realpath(home);
  for (const part of ['Uuli', 'Projects', slug]) {
    dir = join(dir, part);
    const check = addable(dir, access);
    if (!check.ok && check.why !== 'missing') {
      error(409, 'Choose another location for this project.');
    }
    try {
      await mkdir(dir, { mode: 0o700 });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      if (part === slug) error(409, 'This folder exists. Open it instead or choose another name.');
    }
    if (
      !(await lstat(dir)).isDirectory() ||
      (await realpath(dir)) !== dir ||
      !addable(dir, access).ok
    )
      error(409, 'Choose a local folder without symbolic links.');
  }
  const env = {
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
    GIT_TERMINAL_PROMPT: '0',
    HOME: dir
  };
  const git = async (...args: string[]) => {
    const options = { cwd: dir, env, timeoutMs: 15000 };
    const result =
      process.platform === 'win32'
        ? await run('git.exe', args, options)
        : await run('/usr/bin/git', args, options);
    if (!result.ok) throw Error();
  };
  try {
    await git('init', '--template=', '--initial-branch=main', '.');
    await git(
      '-c',
      'user.name=Uuli',
      '-c',
      'user.email=local@uuli.invalid',
      'commit',
      '--allow-empty',
      '--no-gpg-sign',
      '-m',
      'Start project'
    );
  } catch {
    error(
      409,
      'Could not initialize Git. Check your Git installation, then open the folder to try again.'
    );
  }
  return dir;
}
async function savePaths(paths: string[], access: AccessChoice | null, title?: string) {
  const db = (await memory()).db;
  const items = paths.map((v) => {
    const folder = addable(v, access);
    if (!folder.ok) error(400, 'Choose an accessible working folder.');
    const project: Project = {
      name: title || basename(folder.path),
      path: folder.shown,
      id: idOf(folder.shown),
      code: folder.kind === 'code',
      pinned: false
    };
    return project;
  });
  await db.transaction(async (tx) => {
    for (const p of items)
      await tx.query(
        "insert into settings(key,value) values ($1,$2::jsonb) on conflict(key) do update set value=jsonb_set(settings.value,'{code}',excluded.value->'code')",
        [key(p.id), JSON.stringify(p)]
      );
  });
  return { id: items[0].id };
}
// Check before creating a directory for a chat, then check again under the link transaction.
export async function checkNewProject(chat: string) {
  const mem = await memory();
  await mem.db.transaction((tx) => checkLink(tx, chat, null, false));
}
async function checkLink(tx: Tx, chat: string, p: Project | null, switchToAsk: boolean) {
  const current = (
    await tx.query<{ context: string | null; folder_id: string | null }>(
      'select context,folder_id from chats where id=$1 and archived_at is null for update',
      [chat]
    )
  ).rows[0];
  if (!current || current.context?.startsWith('handoff:')) error(409, 'Choose the parent chat.');
  if (Object.hasOwn(activeChats(), chat))
    error(409, 'Wait for this chat to finish replying, then try again.');
  if (sessionOf(chat)) error(409, 'Close the work session in this chat, then try again.');
  const {
    rows: [locks]
  } = await tx.query<{ tree: boolean; workflow: boolean }>(
    `select exists(select 1 from settings where key=$1 and value <> 'null'::jsonb) as tree,
    exists(select 1 from workflow_runs where parent_chat_id=$2 and status not in ('completed','failed','cancelled','stopped')) as workflow`,
    [treeKey(chat), chat]
  );
  if (locks.tree)
    error(409, 'This chat has a worktree. Finish or remove it before linking another project.');
  if (locks.workflow)
    error(409, 'Open Runs and finish or stop the unfinished runs in this chat, then try again.');
  if (current.folder_id) {
    const { defaults } = await resolvedFolder(tx, current.folder_id);
    if (defaults.developer && defaults.project !== p?.path)
      error(
        409,
        'This folder has Developer Mode enabled. Use a separate chat outside it for a different project.'
      );
  }
  // A new workspace must never inherit approvals for the previous location.
  // Only the handoff's explicit confirmation may narrow this chat's mode.
  const choiceKey = chatChoiceKey(chat);
  const choice = (
    await tx.query<{ value: ChatChoice | null }>(
      'select value from settings where key=$1 for update',
      [choiceKey]
    )
  ).rows[0]?.value;
  const resetMode = faster(choice?.mode);
  if (resetMode && !switchToAsk) {
    const problem = {
      message:
        'Switch this chat to Ask me before linking a project. This keeps existing approvals out of the new workspace.',
      needsAskMode: true
    };
    error(409, problem);
  }
  return resetMode;
}
async function attach(tx: Tx, chat: string, p: Project | null, switchToAsk = false) {
  const resetMode = await checkLink(tx, chat, p, switchToAsk);
  if (resetMode) {
    await tx.query(
      "update settings set value=jsonb_set(value - 'autoProject', '{mode}', to_jsonb('ask'::text)) where key=$1",
      [chatChoiceKey(chat)]
    );
  }
  await tx.query('delete from settings where key=any($1::text[])', [
    [projectKey(chat), isolationKey(chat)]
  ]);
  if (p)
    await tx.query('insert into settings(key,value) values($1,$2::jsonb),($3,$4::jsonb)', [
      projectKey(chat),
      JSON.stringify(p.path),
      isolationKey(chat),
      JSON.stringify(p.code)
    ]);
  return resetMode;
}
export async function changeProject(body: z.infer<typeof projectChange>) {
  const mem = await memory();
  const access = await mem.getSetting<AccessChoice>('access');
  if (body.action === 'create')
    return savePaths([await createRoot(body.name, access)], access, body.name);
  if (body.action === 'import') return savePaths(body.paths, access);
  if (body.action === 'edit')
    return mem.db.transaction(async (tx) => {
      const k = key(body.id);
      const p = (
        await tx.query<{ value: Project }>('select value from settings where key=$1 for update', [
          k
        ])
      ).rows[0]?.value;
      if (!p) error(404);
      const previous = p.icon;
      if (body.name) p.name = body.name;
      if (body.pinned !== undefined) p.pinned = body.pinned;
      if (body.icon !== undefined) p.icon = await saveProjectIcon(tx, body.icon);
      await tx.query('update settings set value=$2::jsonb where key=$1', [k, JSON.stringify(p)]);
      if (previous && previous !== p.icon) await collectProjectIcon(tx, previous);
      return { id: p.id };
    });
  const p = body.id ? await mem.getSetting<Project>(key(body.id)) : null;
  if (body.id && (!p || !addable(p.path, access).ok))
    error(409, 'Reopen the working folder to continue.');
  if (body.action === 'folder') {
    const previous = await folderDefaults(body.folder);
    const { defaults } = await resolvedFolder(mem.db, body.folder);
    if (defaults.developer || defaults.project || defaults.choice?.mode === 'auto')
      error(409, 'Change the current working folder in Folder Settings first.');
    await saveDefaults(
      body.folder,
      { ...previous, project: p!.path, ...(p!.code ? { isolated: true } : {}) },
      previous
    );
  } else {
    if (body.action === 'prepare') {
      const { prepareProject } = await import('./workflows/proposals.ts');
      let switched = false;
      await prepareProject(body.proposal, body.code, body.chat, p!.path, async (tx) => {
        switched = await attach(tx, body.chat, p, body.switchToAsk);
      });
      if (switched) await logApproval(body.chat, 'chat-mode', 'revoked', 'chat');
    } else await mem.db.transaction((tx) => attach(tx, body.chat, p));
  }
  return { id: body.id };
}
