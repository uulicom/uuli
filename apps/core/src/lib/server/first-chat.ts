// Quick setup applies folder defaults to the first empty chat as well as future chats.
import { error } from '@sveltejs/kit';
import { memory, type Tx } from '@uuli/memory';
import type { AccessChoice } from '@uuli/contract';
import { supportsAuto, type ChatChoice, type FolderDefaults } from '../chats/models.ts';
import { projectPath, projectSlug } from '../chats/projects.ts';
import { chatChoiceKey, idOf } from './chat-models.ts';
import {
  APPLY_DEFAULTS,
  chatDefaults,
  checkDefaults,
  developerIdentity,
  isolationKey,
  projectKey,
  resolvedFolder,
  saveDefaults,
  treeKey
} from './folder-defaults.ts';
import { logFolderModes } from './approval-history.ts';
import { selectionKey, switching, terminalActive } from './hosts/selection.ts';
import { addable } from './live/write-scope.ts';
import { startProject } from './project-start.ts';

async function available(db: Tx, folder: string, chat: string | undefined, lock = false) {
  const { rows } =
    chat !== undefined
      ? await db.query(
          `select id from chats c where id=$1 and folder_id=$2 and context is null
     and archived_at is null and title_private is not true
     and not exists(select 1 from chats where folder_id=$2 and id<>$1)
     and not exists(select 1 from chat_messages where chat_id=$1)
     ${lock ? 'for update' : ''}`,
          [chat, folder]
        )
      : await db.query(
          'select id from chat_folders where id=$1 and not exists(select 1 from chats where folder_id=$1)',
          [folder]
        );
  if (!rows.length) return;
  const { defaults } = await resolvedFolder(db, folder);
  if (
    defaults.developer ||
    defaults.isolated === false ||
    defaults.checkoutSetup ||
    defaults.choice?.mode === 'auto'
  )
    return;
  const settings = await db.query<{ key: string; value: unknown }>(
    'select key,value from settings where key=any($1::text[])',
    [
      chat === undefined
        ? ['access']
        : [
            'access',
            chatChoiceKey(chat),
            projectKey(chat),
            isolationKey(chat),
            treeKey(chat),
            selectionKey(chat)
          ]
    ]
  );
  const values = new Map(settings.rows.map(({ key, value }) => [key, value]));
  const access = values.get('access') as AccessChoice | undefined;
  if (!access?.liveReads || !access.liveWrites || access.privateMode) return;
  if (chat === undefined) return { defaults, access };
  const choice = values.get(chatChoiceKey(chat)) as ChatChoice | undefined;
  // An empty chat can already have a model or an Auto preference. Neither
  // authorizes a project. Keep the chat's model and require separate review
  // before binding Auto to the new checkout.
  const compatible =
    choice &&
    access.agent &&
    choice.profile === idOf(access.agent) &&
    (!defaults.choice || defaults.choice.profile === choice.profile) &&
    !choice.autoProject &&
    (choice.mode === 'auto' || choice.mode === defaults.choice?.mode);
  if (
    values.has(treeKey(chat)) ||
    values.has(selectionKey(chat)) ||
    switching.has(chat) ||
    terminalActive(chat) ||
    values.get(projectKey(chat)) !== defaults.project ||
    values.get(isolationKey(chat)) !== defaults.isolated ||
    (!compatible && JSON.stringify(choice) !== JSON.stringify(defaults.choice))
  )
    return;
  const { sessionOf, offersOf } = await import('./live/session.ts');
  if (sessionOf(chat) || offersOf(chat).length) return;
  return { defaults, access, choice };
}

async function inspect(folder: string, chat?: string) {
  const state = await available((await memory()).db, folder, chat);
  if (!state) return;
  const { defaults, access } = state;
  const { project, choice } = defaults;
  const { macCommandsAvailable } = await import('./live/mac-command.ts');
  const profile =
    macCommandsAvailable() &&
    access.agent &&
    supportsAuto(access.agent.cli) &&
    (!choice || choice.profile === idOf(access.agent))
      ? idOf(access.agent)
      : undefined;
  if (!project)
    return {
      defaults,
      offer: {
        canEnable: !!profile,
        ...(defaults.teamLogins && { teamLogins: defaults.teamLogins })
      }
    };
  const root = addable(project, access);
  if (!profile || !root.ok || root.kind !== 'code') return;
  const identity = developerIdentity(folder, root.path);
  if (!identity) return;
  return {
    defaults,
    offer: {
      canEnable: true,
      project,
      profile,
      identity,
      connectionsOff: defaults.connectors === false
    }
  };
}

export async function firstChatSetup(folder: string, chat?: string) {
  return (await inspect(folder, chat))?.offer ?? null;
}

export async function setupFirstChat(folder: string, input: Record<string, unknown>) {
  const chat = input.setupChat;
  if (typeof chat !== 'string' || !chat) error(400);
  const state = await inspect(folder, chat);
  if (!state) error(409);
  const { defaults, offer } = state;
  const apply = async (tx: Tx, next: FolderDefaults) => {
    const current = await available(tx, folder, chat, true);
    if (
      !current ||
      (next.developer &&
        (!current.access.agent || idOf(current.access.agent) !== next.choice?.profile))
    )
      error(409);
    await tx.query(APPLY_DEFAULTS, [
      [chat],
      JSON.stringify(
        chatDefaults({
          project: next.project,
          isolated: true,
          choice:
            next.developer && next.choice
              ? {
                  ...next.choice,
                  ...(current.choice?.override && { override: current.choice.override })
                }
              : undefined
        })
      )
    ]);
  };
  if (input.action === 'create' && !defaults.project) {
    if (typeof input.name !== 'string' || input.name.length > 100 || !projectSlug(input.name))
      error(400);
    const logins = (input.teamLogins ?? defaults.teamLogins) as Record<string, string> | undefined;
    const { teamLogins, teamModels } = await checkDefaults(
      {
        teamLogins: logins,
        teamModels:
          defaults.teamModels &&
          Object.fromEntries(
            Object.entries(defaults.teamModels).filter(
              ([cli]) => logins?.[cli] === defaults.teamLogins?.[cli]
            )
          )
      },
      folder
    );
    const project = projectPath(input.name);
    const plan = await startProject(project);
    if (!('revision' in plan) || plan.kind !== 'create') error(422);
    const result = await startProject(project, plan.revision);
    if (!('ready' in result)) error(400);
    try {
      return await saveDefaults(
        folder,
        { ...defaults, teamLogins, teamModels, project, isolated: true },
        defaults,
        undefined,
        apply
      );
    } catch {
      // The local project already exists. Keep it if the chat changed during Git setup.
      error(412, 'Project created. Link it in Folder settings.');
    }
  }
  if (
    input.action === 'enable' &&
    'identity' in offer &&
    input.identity === offer.identity &&
    input.profile === offer.profile &&
    input.project === offer.project &&
    input.connectionsOff === offer.connectionsOff
  ) {
    const saved = await saveDefaults(
      folder,
      {
        ...defaults,
        isolated: true,
        choice: { ...defaults.choice, profile: offer.profile, mode: 'auto' }
      },
      defaults,
      { identity: offer.identity, connections: [] },
      apply
    );
    await logFolderModes(new Map([[chat, defaults.choice ?? null]]), saved.choice);
    return saved;
  }
  error(409);
}
