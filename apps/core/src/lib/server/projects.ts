import { error } from '@sveltejs/kit';
import { memory, type Tx } from '@uuli/memory';
import type { AccessChoice } from '@uuli/contract';
import { createHash } from 'node:crypto';
import { lstat, mkdir, realpath, writeFile, readFile } from 'node:fs/promises';
import { join, basename, isAbsolute } from 'node:path';
import { run } from '@uuli/platform';
import { z } from 'zod';
import {
  projectSlug,
  projectPath,
  projectBaseBranch,
  type Project,
  type ProjectChat,
  type ReturningChat
} from '../chats/projects.ts';
import { readHome } from './homes.ts';
import { projectLink } from './live/scope.ts';
import { addable } from './live/write-scope.ts';
import { clearOffers, sessionOf } from './live/session.ts';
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

// Home only needs the name of the saved branch. Verify the checkout in its original
// chat on selection. Do not open repositories or return draft contents here.
export async function returningWork(): Promise<{ chats: ReturningChat[]; enabled: boolean }> {
  const mem = await memory();
  const access = await mem.getSetting<AccessChoice>('access');
  const hidden = { chats: [], enabled: false };
  if (!access || access.privateMode) return hidden;
  const { rows } = await mem.db.query<{
    id: string;
    title: string;
    title_private: boolean | null;
    created_at: Date;
    updated_at: Date;
    project: string | null;
    branch: string | null;
    draft: boolean;
  }>(`select c.id,c.title,c.title_private,c.created_at,c.updated_at,
    p.value#>>'{}' as project, t.value->>'branch' as branch,
    exists(select 1 from unfinished u where u.chat_id=c.id) as draft
    from chats c
    left join settings p on p.key='chat-project:'||c.id
    left join settings t on t.key='chat-worktree:'||c.id
    where c.archived_at is null and c.title_private is not true
      and coalesce(c.context,'') not like 'handoff:%'
      and (exists(select 1 from chat_messages m where m.chat_id=c.id) or t.value is not null or exists(select 1 from unfinished u where u.chat_id=c.id))
    order by c.updated_at desc limit 60`);
  const chats = (await shownChats(rows))
    .filter((c) => !c.private)
    .map((c) => ({
      id: c.id,
      title: c.title || 'Untitled chat',
      updatedAt: new Date(c.updated_at).getTime(),
      draft: c.draft,
      ...(c.project ? { project: idOf(c.project) } : {}),
      ...(c.branch && access.liveReads && access.liveWrites ? { branch: c.branch } : {})
    }));
  if (JSON.stringify(access) !== JSON.stringify(await mem.getSetting('access'))) return hidden;
  return { chats, enabled: true };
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
    `select c.id,c.title,c.folder_id,c.created_at,c.updated_at,c.title_private,s.value#>>'{}' as project
    from chats c join settings s on s.key='chat-project:'||c.id
    where c.archived_at is null and jsonb_typeof(s.value)='string' order by c.updated_at desc`
  );
  const links = chats.rows.flatMap((row) => {
    const project = lookup.get(row.project) ?? lookup.get(projectLink(row.project));
    return project ? [{ ...row, project }] : [];
  });
  return { projects, chats: await shownChats(links), defaults };
}

// Only initialize an exclusively created, empty directory. Never inherit Git redirects,
// global templates, signing settings or hooks from another checkout.
export async function createRoot(
  title: string,
  access: AccessChoice | null,
  seed?: { name: string; bytes: Buffer }
) {
  if (
    seed &&
    !/^(?:index\.html|draft\.(?:svg|md|txt|csv|docx|xlsx|pptx|pdf|png|jpe?g|webp|gif|wav|mp4|webm|mov|m4v))$/.test(
      seed.name
    )
  )
    error(400, 'Choose a supported draft.');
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
  await initializeRoot(dir, seed);
  return dir;
}

// Only for directories we exclusively created, never an existing checkout.
export function initializeEmptyRoot(dir: string) {
  return initializeRoot(dir);
}
async function initializeRoot(dir: string, seed?: { name: string; bytes: Buffer }) {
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
    if (seed) {
      // The approved snapshot must be present in every isolated checkout of the initial commit.
      const path = join(dir, seed.name);
      if ((await realpath(dir)) !== dir) throw Error();
      await writeFile(path, seed.bytes, { flag: 'wx', mode: 0o600 });
      await git('-c', 'core.autocrlf=false', 'add', '--', seed.name);
      if (!(await lstat(path)).isFile() || !(await readFile(path)).equals(seed.bytes))
        throw Error();
    }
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
}
export async function saveSeededProject(
  title: string,
  access: AccessChoice,
  seed: { name: string; bytes: Buffer }
) {
  const projectName = name.parse(title);
  return savePaths([await createRoot(projectName, access, seed)], access, projectName);
}
export async function linkSeededProject(chat: string, project: string, switchToAsk?: true) {
  const mem = await memory();
  const saved = await mem.getSetting<Project>(key(project));
  const access = await mem.getSetting<AccessChoice>('access');
  if (
    !saved?.code ||
    !access?.liveReads ||
    !access.liveWrites ||
    access.privateMode ||
    access.aiReadsText === false ||
    !addable(saved.path, access).ok
  )
    error(409);
  const { resetMode } = await mem.db.transaction(async (tx) => {
    // Creating the project can take several seconds. Never replace another selection
    // that has since landed in this chat.
    await tx.query('select id from chats where id=$1 for update', [chat]);
    if ((await tx.query('select key from settings where key=$1', [projectKey(chat)])).rows.length)
      error(409);
    return attach(tx, chat, saved, switchToAsk);
  });
  clearOffers(chat);
  await (await import('./coordination.ts')).invalidateCoordination([chat]);
  if (resetMode) await logApproval(chat, 'chat-mode', 'revoked', 'chat');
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
  await mem.db.transaction((tx) => checkLink(tx, chat, null));
}
const launchProject = z.union([
  z.strictObject({
    id,
    base: z.enum(['main', 'local', 'head']),
    switchToAsk: z.literal(true).optional()
  }),
  z.strictObject({ name, draft: id.optional(), switchToAsk: z.literal(true).optional() })
]);
export type LaunchProject = z.infer<typeof launchProject>;

async function buildAccess() {
  const access = await (await memory()).getSetting<AccessChoice>('access');
  if (
    !access?.liveReads ||
    !access.liveWrites ||
    access.privateMode ||
    access.aiReadsText === false
  )
    error(409, 'Allow file access and edits in Settings to start a working copy.');
  const { worktreeMissing } = await import('./live/worktree.ts');
  if (worktreeMissing())
    error(
      409,
      'This computer can’t start a separate Git copy. Check Git and the work session settings.'
    );
  return access;
}
async function buildProject(id: string) {
  const access = await buildAccess();
  const p = await (await memory()).getSetting<Project>(key(id));
  if (!p?.code || idOf(p.path) !== id) error(409, 'Choose a local Git project.');
  const root = addable(p.path, access);
  if (!root.ok || root.kind !== 'code')
    error(409, 'Reopen the working folder or choose another Git project.');
  return { p, root, access };
}
export async function reviewProjectBase(project: string) {
  if (!id.safeParse(project).success) error(400);
  const { root, access } = await buildProject(project);
  const { preferredBase } = await import('./live/worktree.ts');
  return preferredBase(root.path, access);
}

// Validate the reviewed path and base before creating a directory or linking the chat.
export async function resolveLaunchProject(
  chat: string,
  raw: unknown,
  reviewed: { path: string; baseBranch: string }
) {
  const parsed = launchProject.safeParse(raw);
  if (!parsed.success) error(400, 'Check the project name or choose an existing project.');
  const choice = parsed.data;
  const base = 'base' in choice ? choice.base : 'local';
  if (
    choice.switchToAsk ||
    projectBaseBranch(base) !== reviewed.baseBranch ||
    ('name' in choice && projectPath(choice.name) !== reviewed.path)
  )
    error(409, 'Review the project and starting branch again.');
  let project: string;
  if ('id' in choice) project = choice.id;
  else {
    await buildAccess();
    await checkNewProject(chat);
    const created = choice.draft
      ? await (await import('./creations.ts')).createDraftProject(chat, choice.name, choice.draft)
      : await changeProject({ action: 'create', name: choice.name });
    if (!created.id) error(409, 'Couldn’t prepare this project.');
    project = created.id;
  }
  const { p } = await buildProject(project);
  if (p.path !== reviewed.path) error(409, 'The project changed. Choose it again.');
  return {
    path: p.path,
    base,
    attach: (tx: Tx) => attach(tx, chat, p)
  };
}
import { selectionKey, switching } from './hosts/selection.ts';
async function checkLink(tx: Tx, chat: string, p: Project | null) {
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
  if (
    switching.has(chat) ||
    (
      await tx.query("select 1 from settings where key=$1 and value <> 'null'::jsonb", [
        selectionKey(chat)
      ])
    ).rows.length
  )
    error(409, 'Switch to this computer before changing projects.');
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
}

async function attach(tx: Tx, chat: string, p: Project | null, switchToAsk = false) {
  await checkLink(tx, chat, p);
  const previous =
    (
      await tx.query<{ value: string }>('select value from settings where key=$1 for update', [
        projectKey(chat)
      ])
    ).rows[0]?.value ?? null;
  // Mode, model and login are chat preferences. A checkout approval belongs to one
  // workspace. Older review cards may still explicitly request a switch to Ask.
  const choiceKey = chatChoiceKey(chat);
  const choice = (
    await tx.query<{ value: ChatChoice | null }>(
      'select value from settings where key=$1 for update',
      [choiceKey]
    )
  ).rows[0]?.value;
  const resetMode = switchToAsk && faster(choice?.mode);
  if (choice && (resetMode || choice.autoProject)) {
    const next = { ...choice };
    delete next.autoProject;
    if (resetMode) next.mode = 'ask';
    await tx.query('update settings set value=$2::jsonb where key=$1', [
      choiceKey,
      JSON.stringify(next)
    ]);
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
  return { resetMode, changed: resetMode || previous !== (p?.path ?? null) };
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
      await prepareProject(body.proposal, body.code, body.chat, p!.path, (tx) =>
        attach(tx, body.chat, p, body.switchToAsk)
      );
    } else {
      const { changed } = await mem.db.transaction((tx) => attach(tx, body.chat, p));
      clearOffers(body.chat);
      if (changed) await (await import('./coordination.ts')).invalidateCoordination([body.chat]);
    }
  }
  return { id: body.id };
}
