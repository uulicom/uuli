import { isAbsolute } from 'node:path';
import { error } from '@sveltejs/kit';
import type { AccessChoice } from '@uuli/contract';
import { memory } from '@uuli/memory';
import type { FolderDefaults } from '../chats/models.ts';
import { checkedChoice } from './chat-models.ts';
import { sensitiveInput } from './direct-input.ts';
import { addable } from './live/write-scope.ts';

export const folderKey = (id: string) => 'folder-defaults:' + id;
export const projectKey = (chat: string) => 'chat-project:' + chat;

export const connectorKey = (chat: string) => 'chat-connectors:' + chat;
export const isolationKey = (chat: string) => 'chat-isolated:' + chat;
export const treeKey = (chat: string) => 'chat-worktree:' + chat;
export const workDefault = 'work-session-isolated';

export async function isolateByDefault(chat: string) {
  const mem = await memory();
  const choice = await mem.getSetting<boolean>(isolationKey(chat));
  return typeof choice === 'boolean'
    ? choice
    : (await mem.getSetting<boolean>(workDefault)) === true;
}

export async function checkDefaults(raw: unknown): Promise<FolderDefaults> {
  if (
    !raw ||
    typeof raw !== 'object' ||
    Array.isArray(raw) ||
    Object.keys(raw).some(
      (k) => k !== 'choice' && k !== 'project' && k !== 'isolated' && k !== 'connectors'
    )
  )
    error(400);
  const { choice, project, isolated, connectors } = raw as FolderDefaults;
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
    if (defaults.choice.mode) error(400, 'Choose a mode in a chat.');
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

export async function saveDefaults(id: string, raw: unknown) {
  const defaults = await checkDefaults(raw);
  const db = (await memory()).db;
  await db.transaction(async (tx) => {
    if (!(await tx.query('select 1 from chat_folders where id=$1', [id])).rows.length) error(404);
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
  });
  return defaults;
}

// Copy only the chosen values. The chat can subsequently be edited independently.
// A move retaining the same profile/model keeps its more specific choices.
export const APPLY_DEFAULTS = `insert into settings(key,value)
 select prefix || id, item from unnest($1::text[]) as ids(id)
 cross join (values ('chat-model:', $2::jsonb->'choice'), ('chat-project:', $2::jsonb->'project'), ('chat-connectors:', $2::jsonb->'connectors'), ('chat-isolated:', $2::jsonb->'isolated')) as prefs(prefix,item)
 where item is not null
 on conflict(key) do update set value=case
 when settings.value->>'profile'=excluded.value->>'profile' and
 (excluded.value->'override' is null or
  (settings.value#>>'{override,model}'=excluded.value#>>'{override,model}' and excluded.value#>>'{override,effort}'=''))
 then settings.value else excluded.value end`;
