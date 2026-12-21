import { asSetup } from '../chats/development.ts';
import { createHash } from 'node:crypto';
import { statSync } from 'node:fs';
import { join, isAbsolute } from 'node:path';
import { error } from '@sveltejs/kit';
import type { AccessChoice } from '@uuli/contract';
import { memory } from '@uuli/memory';
import type { FolderDefaults } from '../chats/models.ts';
import { logApproval, logFolderModes } from './approval-history.ts';
import { checkedChoice } from './chat-models.ts';
import { developerSensitive, sensitiveInput } from './direct-input.ts';
import { addable } from './live/write-scope.ts';

export const folderKey = (id: string) => 'folder-defaults:' + id;
export const projectKey = (chat: string) => 'chat-project:' + chat;

export const connectorKey = (chat: string) => 'chat-connectors:' + chat;
export const isolationKey = (chat: string) => 'chat-isolated:' + chat;
export const previousTreesKey = (chat: string) => 'chat-previous-worktrees:' + chat;
export const treeKey = (chat: string) => 'chat-worktree:' + chat;
export const workDefault = 'work-session-isolated';

export async function isolateByDefault(chat: string) {
  const mem = await memory();
  const choice = await mem.getSetting<boolean>(isolationKey(chat));
  return typeof choice === 'boolean'
    ? choice
    : (await mem.getSetting<boolean>(workDefault)) === true;
}

// A path can be reused by a different checkout. Bind the folder decision to both directories.
export function developerIdentity(folder: string, path: string, legacyProfile?: string) {
  try {
    const ids = [path, join(path, '.git')].map((name) => {
      const { dev, ino, birthtimeMs } = statSync(name);
      return [dev, ino, birthtimeMs];
    });
    return createHash('sha256')
      .update(
        JSON.stringify(legacyProfile ? [folder, legacyProfile, path, ids] : [folder, path, ids])
      )
      .digest('hex');
  } catch {
    return '';
  }
}

// Never inherit native access from a parent folder or from an unrelated checkout.
export async function developerFolder(chat: string, profile: string, project: string) {
  const mem = await memory();
  const { rows } = await mem.db.query<{ folder_id: string | null }>(
    'select folder_id from chats where id=$1 and archived_at is null',
    [chat]
  );
  const id = rows[0]?.folder_id;
  if (!id) return;
  const defaults = await folderDefaults(id);
  if (!defaults.project || defaults.isolated === false) return;
  const root = addable(defaults.project, await mem.getSetting<AccessChoice>('access'));
  if (!root.ok || root.kind !== 'code' || root.path !== project) return;
  const identity = developerIdentity(id, root.path);
  if (!identity) return;
  const grant = defaults.developer;
  const matches =
    grant?.scope === 'folder'
      ? grant.identity === identity
      : defaults.choice?.profile === profile &&
        defaults.choice.mode === 'auto' &&
        grant?.identity === developerIdentity(id, root.path, profile);
  const saved = matches && defaults.isolated === true ? grant : undefined;
  return { id, identity, defaults, saved };
}

export async function checkDefaults(
  raw: unknown,
  folder?: string,
  approvingDeveloper = false
): Promise<FolderDefaults> {
  if (
    !raw ||
    typeof raw !== 'object' ||
    Array.isArray(raw) ||
    Object.keys(raw).some(
      (k) =>
        k !== 'choice' &&
        k !== 'project' &&
        k !== 'isolated' &&
        k !== 'connectors' &&
        k !== 'developer' &&
        k !== 'development'
    )
  )
    error(400);
  const { choice, project, isolated, connectors, development, developer } = raw as FolderDefaults;
  const defaults: FolderDefaults = {};
  if (connectors !== undefined) {
    if (typeof connectors !== 'boolean') error(400);
    defaults.connectors = connectors;
  }
  if (isolated !== undefined) {
    if (typeof isolated !== 'boolean') error(400);
    defaults.isolated = isolated;
  }
  if (choice !== undefined) {
    defaults.choice = await checkedChoice(choice, false, developer?.scope === 'folder');
    if (defaults.choice.override?.effort === 'persistent')
      error(400, 'Choose Persistent in a chat.');
  }
  if (project !== undefined) {
    const sensitive = approvingDeveloper || developer ? developerSensitive : sensitiveInput;
    if (
      typeof project !== 'string' ||
      project.length > 4096 ||
      (!isAbsolute(project) && !project.startsWith('~/')) ||
      /\p{Cc}/u.test(project) ||
      sensitive(project)
    )
      error(400);
    const access = await (await memory()).getSetting<AccessChoice>('access');
    const result = addable(project, access);
    if (!result.ok || sensitive(result.shown) || /\p{Cc}/u.test(result.shown)) error(400);
    defaults.project = result.shown;
    if (
      developer &&
      folder &&
      defaults.choice &&
      (defaults.choice.mode === 'auto' ||
        (!defaults.choice.mode && developer.scope === 'folder')) &&
      isolated === true &&
      result.kind === 'code'
    ) {
      const identity = developerIdentity(
        folder,
        result.path,
        developer.scope === 'folder' ? undefined : defaults.choice.profile
      );
      if (
        identity &&
        identity === developer.identity &&
        Array.isArray(developer.connections) &&
        developer.connections.every((k) => typeof k === 'string' && /^[a-f0-9]{64}$/.test(k))
      )
        defaults.developer = developer;
    }
    if (
      developer &&
      !defaults.developer &&
      !approvingDeveloper &&
      sensitiveInput(project, result.shown)
    )
      error(400);
  }
  if (development !== undefined) {
    const trusted = approvingDeveloper || !!defaults.developer;
    const { validDevelopment, projectOptions } = await import('./live/development.ts');
    if (
      !folder ||
      !defaults.project ||
      isolated !== true ||
      !validDevelopment(development, trusted)
    )
      error(400);
    const services = asSetup(development).launches.flatMap((l) => l.services);
    if (connectors === false && services.some((s) => s.credentials.length)) error(400);
    const options = await projectOptions(folder, defaults.project, false, trusted);
    if (
      !options ||
      services.flatMap((s) => s.files).some((f) => !options.files.includes(f)) ||
      services
        .flatMap((s) => s.credentials)
        .some((id) => !options.credentials.some((c) => c.id === id))
    )
      error(409);
    defaults.development = development;
  }
  return defaults;
}

// Old folder settings can still contain a persistent override. Keep the model and project.
export function safeFolderDefaults(defaults: FolderDefaults): FolderDefaults {
  const choice = defaults.choice;
  if (choice?.override?.effort !== 'persistent') return defaults;
  return { ...defaults, choice: { ...choice, override: { ...choice.override, effort: '' } } };
}

export async function folderDefaults(id: string) {
  const db = (await memory()).db;
  const r = await db.query<{ value: FolderDefaults | null }>(
    'select s.value from chat_folders f left join settings s on s.key=$2 where f.id=$1',
    [id, folderKey(id)]
  );
  if (!r.rows.length) error(404);
  return safeFolderDefaults(r.rows[0].value ?? {});
}

// Only the settings screen and an explicit native access card can create trust.
export async function saveDefaults(
  id: string,
  raw: unknown,
  expected?: FolderDefaults,
  approveDeveloper?: { identity?: string; connections: string[] }
) {
  const defaults = await checkDefaults(raw, id, !!approveDeveloper);
  if (approveDeveloper) {
    const { macCommandsAvailable } = await import('./live/mac-command.ts');
    if (
      !macCommandsAvailable() ||
      !defaults.project ||
      defaults.isolated !== true ||
      !defaults.choice ||
      (defaults.choice.mode && defaults.choice.mode !== 'auto')
    )
      error(400);
    const access = await (await memory()).getSetting<AccessChoice>('access');
    const root = addable(defaults.project, access);
    if (!root.ok || root.kind !== 'code') error(400);
    if (!defaults.choice.mode) defaults.choice = await checkedChoice(defaults.choice, false, true);
    const identity = developerIdentity(id, root.path);
    if (!identity) error(400);
    if (approveDeveloper.identity && approveDeveloper.identity !== identity) error(409);
    defaults.developer = { scope: 'folder', identity, connections: approveDeveloper.connections };
  }
  const db = (await memory()).db;
  const old = await db.transaction(async (tx) => {
    const result = await tx.query<{ value: FolderDefaults | null }>(
      'select s.value from chat_folders f left join settings s on s.key=$2 where f.id=$1 for update of f',
      [id, folderKey(id)]
    );
    if (!result.rows.length) error(404);
    const prior = result.rows[0].value?.developer;
    if (
      defaults.developer &&
      !approveDeveloper &&
      (prior?.identity !== defaults.developer.identity ||
        prior.scope !== defaults.developer.scope ||
        JSON.stringify(prior.connections) !== JSON.stringify(defaults.developer.connections))
    )
      error(409);
    if (
      expected &&
      JSON.stringify(safeFolderDefaults(result.rows[0].value ?? {})) !== JSON.stringify(expected)
    )
      error(409);
    if (
      !defaults.choice &&
      !defaults.project &&
      defaults.isolated === undefined &&
      defaults.connectors === undefined
    )
      await tx.query('delete from settings where key=$1', [folderKey(id)]);
    else
      await tx.query(
        'insert into settings(key,value) values ($1,$2::jsonb) on conflict(key) do update set value=excluded.value',
        [folderKey(id), JSON.stringify(defaults)]
      );
    return result.rows[0].value;
  });
  if (JSON.stringify(old?.developer) !== JSON.stringify(defaults.developer)) {
    if (old?.developer) (await import('./live/session.ts')).revokeDeveloper(old.developer.identity);
    await logApproval(null, 'native-work', defaults.developer ? 'allowed' : 'revoked', 'folder');
  }
  if (JSON.stringify(old?.development) !== JSON.stringify(defaults.development))
    await logApproval(
      null,
      'development-environment',
      defaults.development ? 'allowed' : 'revoked',
      'folder'
    );
  if (
    old?.choice?.mode !== defaults.choice?.mode ||
    old?.choice?.profile !== defaults.choice?.profile ||
    old?.project !== defaults.project ||
    old?.isolated !== defaults.isolated
  )
    await logFolderModes(new Map([[null, old?.choice ?? null]]), defaults.choice);
  return defaults;
}

// Only bind Auto to a project when both were chosen together. startAuto rechecks
// isolation, access and the exact project before creating a worktree.
export function chatDefaults(defaults: FolderDefaults) {
  const { choice, project, isolated } = defaults;
  if (choice?.mode !== 'auto' || !project || isolated === false) return defaults;
  return { ...defaults, choice: { ...choice, autoProject: project } };
}

// Copy only the chosen values. The chat can subsequently be edited independently.
// A move retaining the same profile/model keeps its more specific choices.
export const APPLY_DEFAULTS = `insert into settings(key,value)
 select prefix || id, item from unnest($1::text[]) as ids(id)
 cross join (values ('chat-model:', $2::jsonb->'choice'), ('chat-project:', $2::jsonb->'project'), ('chat-connectors:', $2::jsonb->'connectors'), ('chat-isolated:', $2::jsonb->'isolated')) as prefs(prefix,item)
 where item is not null
 on conflict(key) do update set value=case
 when settings.value->>'profile'=excluded.value->>'profile' then
   (case when excluded.value ? 'mode' then settings.value - 'mode' - 'autoProject'
         else settings.value end)
   || (case when settings.value#>>'{override,model}'=excluded.value#>>'{override,model}'
                 and excluded.value#>>'{override,effort}'=''
            then excluded.value - 'override' else excluded.value end)
 else excluded.value end`;
