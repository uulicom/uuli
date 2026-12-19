import { asSetup } from '../chats/development.ts';
import { isAbsolute } from 'node:path';
import { error } from '@sveltejs/kit';
import type { AccessChoice } from '@uuli/contract';
import { memory } from '@uuli/memory';
import type { FolderDefaults } from '../chats/models.ts';
import { logApproval, logFolderModes } from './approval-history.ts';
import { checkedChoice } from './chat-models.ts';
import { sensitiveInput } from './direct-input.ts';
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

export async function checkDefaults(raw: unknown, folder?: string): Promise<FolderDefaults> {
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
        k !== 'development'
    )
  )
    error(400);
  const { choice, project, isolated, connectors, development } = raw as FolderDefaults;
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
    defaults.choice = await checkedChoice(choice);
    if (defaults.choice.override?.effort === 'persistent')
      error(400, 'Choose Persistent in a chat.');
  }
  if (project !== undefined) {
    if (
      typeof project !== 'string' ||
      project.length > 4096 ||
      (!isAbsolute(project) && !project.startsWith('~/')) ||
      /\p{Cc}/u.test(project) ||
      sensitiveInput(project)
    )
      error(400);
    const access = await (await memory()).getSetting<AccessChoice>('access');
    const result = addable(project, access);
    if (!result.ok || sensitiveInput(result.shown) || /\p{Cc}/u.test(result.shown)) error(400);
    defaults.project = result.shown;
  }
  if (development !== undefined) {
    const { validDevelopment, projectOptions } = await import('./live/development.ts');
    if (!folder || !defaults.project || isolated !== true || !validDevelopment(development))
      error(400);
    const services = asSetup(development).launches.flatMap((l) => l.services);
    if (connectors === false && services.some((s) => s.credentials.length)) error(400);
    const options = await projectOptions(folder, defaults.project);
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

export async function saveDefaults(id: string, raw: unknown, expected?: FolderDefaults) {
  const defaults = await checkDefaults(raw, id);
  const db = (await memory()).db;
  const old = await db.transaction(async (tx) => {
    const result = await tx.query<{ value: FolderDefaults | null }>(
      'select s.value from chat_folders f left join settings s on s.key=$2 where f.id=$1 for update of f',
      [id, folderKey(id)]
    );
    if (!result.rows.length) error(404);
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
