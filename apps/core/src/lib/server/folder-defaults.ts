import { revokeWorkerPermissions } from './live/worker-grants.ts';
import { asSetup, launchFiles } from '../chats/development.ts';
import { createHash } from 'node:crypto';
import { statSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { join, isAbsolute } from 'node:path';
import { error } from '@sveltejs/kit';
import type { AccessChoice } from '@uuli/contract';
import { memory, type Tx } from '@uuli/memory';
import type { CheckoutSetup, FolderDefaults } from '../chats/models.ts';
import { logApproval, logFolderModes } from './approval-history.ts';
import { catalog, checkedChoice, validChoice } from './chat-models.ts';
import { projectLink } from './live/scope.ts';
import { addable } from './live/write-scope.ts';

export const folderKey = (id: string) => 'folder-defaults:' + id;
export const projectKey = (chat: string) => 'chat-project:' + chat;

export const connectorKey = (chat: string) => 'chat-connectors:' + chat;
export const isolationKey = (chat: string) => 'chat-isolated:' + chat;
export const previousTreesKey = (chat: string) => 'chat-previous-worktrees:' + chat;
export const treeKey = (chat: string) => 'chat-worktree:' + chat;
export const workDefault = 'work-session-isolated';

// The review card can suggest a copy without making the chat eligible for
// automatic work. Auto still requires the existing explicit mode and scope.
export async function isolateByDefault(chat?: string, purpose: 'review' | 'auto' = 'auto') {
  const mem = await memory();
  const choice = chat && (await mem.getSetting<boolean>(isolationKey(chat)));
  if (typeof choice === 'boolean') return choice;
  const setting = await mem.getSetting<boolean>(workDefault);
  return typeof setting === 'boolean' ? setting : purpose === 'review';
}

// Mount device numbers can change on reboot. Read each path once so an old
// approval can only be upgraded for the exact objects that passed the check.
function folderIdentity(
  folder: string,
  path: string,
  profile?: string,
  direct = false,
  saved?: string
) {
  try {
    const stats = (direct ? [path] : [path, join(path, '.git')]).map((name) => statSync(name));
    const hash = (ids: number[][]) =>
      createHash('sha256')
        .update(JSON.stringify(profile ? [folder, profile, path, ids] : [folder, path, ids]))
        .digest('hex');
    const stable = hash(stats.map(({ ino, birthtimeMs }) => [ino, birthtimeMs]));
    if (saved === undefined || saved === stable) return stable;
    const legacy = hash(stats.map(({ dev, ino, birthtimeMs }) => [dev, ino, birthtimeMs]));
    return saved === legacy ? stable : '';
  } catch {
    return '';
  }
}

export function developerIdentity(
  folder: string,
  path: string,
  legacyProfile?: string,
  direct = false
) {
  return folderIdentity(folder, path, legacyProfile, direct);
}

export function developerIdentityMatches(
  saved: string | undefined,
  folder: string,
  path: string,
  legacyProfile?: string,
  direct = false
) {
  return !!saved && !!folderIdentity(folder, path, legacyProfile, direct, saved);
}

function verifiedGrant(id: string, defaults: FolderDefaults, root: string) {
  const grant = defaults.developer;
  if (!grant?.identity) return '';
  const profile = grant.scope === 'folder' ? undefined : defaults.choice?.profile;
  if (grant.scope !== 'folder' && !profile) return '';
  return folderIdentity(id, root, profile, defaults.isolated === false, grant.identity);
}

// Resolve trust on every use. Child folders never store a copy of the parent's approval.
export async function resolvedFolder(db: Tx, id: string) {
  const { rows } = await db.query<{ id: string; name: string; value: FolderDefaults | null }>(
    `with recursive parents as (
      select id, name, parent_id, 0 as depth from chat_folders where id=$1
      union all
      select f.id, f.name, f.parent_id, p.depth+1 from parents p join chat_folders f on f.id=p.parent_id
    ) select p.id, p.name, s.value from parents p left join settings s on s.key='folder-defaults:' || p.id order by p.depth`,
    [id]
  );
  if (!rows.length) error(404);
  const own = safeFolderDefaults(rows[0].value ?? {});
  const grants: NonNullable<FolderDefaults['mcp']> = {};
  const sources = new Map<string, string>();
  for (const row of rows.slice().reverse()) {
    for (const [account, level] of Object.entries(row.value?.mcp ?? {})) {
      grants[account] = level;
      sources.set(account, row.name);
    }
  }
  const local = { id, grants, sources, defaults: own, path: [id], inherited: undefined };
  if (own.developer) return local;
  const index = rows.findIndex((r) => r.value?.developer || r.value?.inheritDeveloper === false);
  if (index < 1) return local;
  const parent = rows[index];
  const saved = parent.value!;
  if (saved.developer?.scope !== 'folder' || !saved.project) return local;
  const path = rows.slice(0, index);
  const defaults: FolderDefaults = {
    project: saved.project,
    choice: saved.choice,
    isolated: saved.isolated,
    connectors: saved.connectors,
    developer: { ...saved.developer, connections: [] }
  };
  for (const { value: child } of [...path].reverse()) {
    if (!child) continue;
    if (
      (child.project && projectLink(child.project) !== projectLink(saved.project)) ||
      (child.isolated !== undefined && child.isolated !== saved.isolated) ||
      (child.choice?.mode && child.choice.mode !== 'auto')
    )
      return local;
    if (child.choice)
      defaults.choice = { ...child.choice, mode: child.choice.mode ?? saved.choice?.mode };
    defaults.connectors = child.connectors ?? defaults.connectors;
  }
  return {
    id: parent.id,
    grants,
    sources,
    path: [...path.map((r) => r.id), parent.id],
    defaults: safeFolderDefaults(defaults),
    inherited: { name: parent.name, project: saved.project, isolated: saved.isolated }
  };
}

// Only return display fields for this folder. Never put project paths, identities
// or connection credentials in the sidebar.
export async function folderAccess(folder: string) {
  const mem = await memory();
  const { accounts } = await import('./connections/store.ts');
  const { grants, sources, defaults, inherited, id } = await resolvedFolder(mem.db, folder);
  const project = defaults.project;
  const root =
    project && defaults.developer && addable(project, await mem.getSetting<AccessChoice>('access'));
  const valid =
    root &&
    root.ok &&
    (defaults.isolated === false || root.kind === 'code') &&
    verifiedGrant(id, defaults, root.path);
  const entries = (await accounts()).flatMap(({ id, label, status }) => {
    const level = grants[id];
    if (level !== 'read' && level !== 'write') return [];
    return [{ id, label, status, level, from: sources.get(id) }];
  });
  return {
    developer: !defaults.developer
      ? 'off'
      : !valid
        ? 'stale'
        : defaults.developer.scope === 'folder'
          ? 'folder'
          : 'profile',
    from: inherited?.name,
    entries
  };
}

export async function folderView(id: string) {
  const raw = await storedDefaults(id);
  const defaults = safeFolderDefaults(raw);
  const mem = await memory();
  const { inherited } = await resolvedFolder(mem.db, id);
  if (!defaults.developer && !defaults.checkoutSetup) return { ...defaults, inherited };
  const root =
    defaults.project && addable(defaults.project, await mem.getSetting<AccessChoice>('access'));
  const project = root && root.ok ? root.path : undefined;
  const grant = defaults.developer;
  const setup = defaults.checkoutSetup;
  const identity = project && verifiedGrant(id, defaults, project);
  const checkout =
    project && setup?.identity && folderIdentity(id, project, undefined, false, setup.identity);
  const stale = !!grant && !identity;
  const next = { ...raw };
  if (grant && identity && identity !== grant.identity) next.developer = { ...grant, identity };
  if (setup && checkout && checkout !== setup.identity)
    next.checkoutSetup = { ...setup, identity: checkout };
  if (next.developer !== grant || next.checkoutSetup !== setup) {
    // A concurrent edit or revocation wins over this migration.
    const changed = await mem.db.query(
      'update settings set value=$2::jsonb where key=$1 and value=$3::jsonb returning key',
      [folderKey(id), JSON.stringify(next), JSON.stringify(raw)]
    );
    if (!changed.rows.length) error(409);
    if (grant && identity && identity !== grant.identity)
      (await import('./live/session.ts')).upgradeDeveloper(grant.identity, identity);
  }
  return { ...safeFolderDefaults(next), inherited, ...(stale && { developerStale: true }) };
}
export async function developerFolder(chat: string, profile: string, project: string) {
  const mem = await memory();
  const { rows } = await mem.db.query<{ folder_id: string | null }>(
    'select folder_id from chats where id=$1 and archived_at is null',
    [chat]
  );
  const folder = rows[0]?.folder_id;
  if (!folder) return;
  return developerFolderById(folder, profile, project);
}

export async function developerFolderById(folder: string, profile: string, project: string) {
  const mem = await memory();
  const { id, defaults, path } = await resolvedFolder(mem.db, folder);
  if (!defaults.project) return;
  const direct = defaults.isolated === false;
  const root = addable(defaults.project, await mem.getSetting<AccessChoice>('access'));
  if (!root.ok || (!direct && root.kind !== 'code') || root.path !== project) return;
  const identity = developerIdentity(id, root.path, undefined, direct);
  if (!identity) return;
  const grant = defaults.developer;
  const matches =
    grant?.scope === 'folder'
      ? developerIdentityMatches(grant.identity, id, root.path, undefined, direct)
      : defaults.choice?.profile === profile &&
        defaults.choice.mode === 'auto' &&
        developerIdentityMatches(grant?.identity, id, root.path, profile);
  const saved =
    matches && (defaults.isolated === true || (direct && grant?.scope === 'folder'))
      ? grant
      : undefined;
  return { id, identity, defaults, saved, path, direct };
}

// Setup is a folder preference. Neither a path in chat nor a moved checkout inherits it.
export function validCheckoutSetup(setup: CheckoutSetup) {
  const safe = (path: string) =>
    typeof path === 'string' &&
    path.length <= 400 &&
    path
      .split('/')
      .every((part) => /^[a-zA-Z0-9_@-][a-zA-Z0-9_@. -]*$/.test(part) && !part.endsWith('.git'));
  return (
    !!setup &&
    Array.isArray(setup.links) &&
    setup.links.length <= 32 &&
    setup.links.every(safe) &&
    new Set(setup.links).size === setup.links.length &&
    !setup.links.some((p) => setup.links.some((q) => q.startsWith(p + '/'))) &&
    (setup.cargoTarget === undefined || safe(setup.cargoTarget)) &&
    (setup.docs === undefined || typeof setup.docs === 'boolean') &&
    (setup.command === undefined ||
      (typeof setup.command === 'string' &&
        setup.command.length <= 1000 &&
        !/\p{Cc}/u.test(setup.command))) &&
    Object.keys(setup).every((k) =>
      ['command', 'links', 'docs', 'cargoTarget', 'identity'].includes(k)
    )
  );
}

export async function checkoutSettings(chat: string, source: string) {
  const mem = await memory();
  const { rows } = await mem.db.query<{ folder_id: string }>(
    'select folder_id from chats where id=$1 and archived_at is null',
    [chat]
  );
  const id = rows[0]?.folder_id;
  if (!id) return;
  const settings = await folderDefaults(id);
  const setup = settings.checkoutSetup;
  if (
    !settings.project ||
    !setup?.identity ||
    !validCheckoutSetup(setup) ||
    !developerIdentityMatches(setup.identity, id, source)
  )
    return;
  const access = await mem.getSetting<AccessChoice>('access');
  const root = addable(settings.project, access);
  if (
    !access?.liveReads ||
    !access.liveWrites ||
    access.privateMode ||
    !root.ok ||
    root.path !== source
  )
    return;
  if (!settings.isolated || !developerIdentityMatches(settings.developer?.identity, id, source))
    return {
      docs: setup.docs,
      links: [],
      identity: setup.identity,
      command: undefined,
      cargoTarget: undefined
    };
  return setup;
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
        k !== 'teamLogins' &&
        k !== 'teamModels' &&
        k !== 'agentNotes' &&
        k !== 'defaultWorkflowId' &&
        k !== 'maxConcurrentWorkers' &&
        k !== 'choice' &&
        k !== 'project' &&
        k !== 'isolated' &&
        k !== 'connectors' &&
        k !== 'developer' &&
        k !== 'nativeFiles' &&
        k !== 'checkoutSetup' &&
        k !== 'inheritDeveloper' &&
        k !== 'development'
    )
  )
    error(400);
  const {
    choice,
    project,
    isolated,
    connectors,
    development,
    nativeFiles,
    developer,
    inheritDeveloper,
    checkoutSetup
  } = raw as FolderDefaults;
  const defaults: FolderDefaults = {};
  const { agentNotes, defaultWorkflowId, maxConcurrentWorkers, teamLogins, teamModels } =
    raw as FolderDefaults;
  if (
    teamModels !== undefined &&
    (!teamModels || typeof teamModels !== 'object' || Array.isArray(teamModels) || !teamLogins)
  )
    error(400);
  if (teamLogins !== undefined) {
    if (!folder || !teamLogins || typeof teamLogins !== 'object' || Array.isArray(teamLogins))
      error(400);
    const { profiles } = await catalog();
    const prior = await storedDefaults(folder);
    const saved = prior.teamLogins;
    for (const [cli, id] of Object.entries(teamLogins)) {
      // Keep a disconnected preference until the user clears or replaces it.
      if (
        typeof id !== 'string' ||
        !id ||
        (saved?.[cli] !== id &&
          !profiles.some(
            (p) =>
              p.cli === cli &&
              p.id === id &&
              !p.signInId &&
              !p.chatOnly &&
              !p.limited &&
              !p.textLimit
          ))
      )
        error(400, 'Choose a connected team profile for this provider.');
    }
    if (Object.keys(teamLogins).length) defaults.teamLogins = teamLogins;
    for (const [cli, raw] of Object.entries(teamModels ?? {})) {
      const id = teamLogins[cli];
      const profile = profiles.find(
        (p) =>
          p.cli === cli && p.id === id && !p.signInId && !p.chatOnly && !p.limited && !p.textLimit
      );
      const previous = saved?.[cli] === id && prior.teamModels?.[cli];
      const pick = profile ? validChoice(profile, raw) : null;
      const keep = previous && raw?.model === previous.model && raw?.effort === previous.effort;
      if (!id || (!pick && !keep) || raw.effort === 'persistent')
        error(400, 'Choose an available team model and reasoning level.');
      if (raw.model || raw.effort)
        (defaults.teamModels ??= {})[cli] = { model: raw.model, effort: raw.effort };
    }
  }
  if (agentNotes !== undefined) {
    if (
      !agentNotes ||
      typeof agentNotes !== 'object' ||
      Array.isArray(agentNotes) ||
      Object.entries(agentNotes).some(
        ([k, v]) => !/^[a-z0-9-]{1,80}$/.test(k) || typeof v !== 'string' || v.length > 8000
      )
    )
      error(400);
    defaults.agentNotes = agentNotes;
  }
  if (defaultWorkflowId !== undefined) {
    if (typeof defaultWorkflowId !== 'string' || !/^[a-z0-9-]{1,80}$/.test(defaultWorkflowId))
      error(400);
    defaults.defaultWorkflowId = defaultWorkflowId;
  }
  if (maxConcurrentWorkers !== undefined) {
    if (!Number.isSafeInteger(maxConcurrentWorkers) || maxConcurrentWorkers < 1) error(400);
    defaults.maxConcurrentWorkers = maxConcurrentWorkers;
  }
  if (inheritDeveloper !== undefined) {
    if (inheritDeveloper !== false || !folder) error(400);
    defaults.inheritDeveloper = false;
  }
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
    if (
      typeof project !== 'string' ||
      project.length > 4096 ||
      (!isAbsolute(project) && !project.startsWith('~/')) ||
      /\p{Cc}/u.test(project)
    )
      error(400);
    const access = await (await memory()).getSetting<AccessChoice>('access');
    const result = addable(project, access);
    if (!result.ok || /\p{Cc}/u.test(result.shown)) error(400);
    defaults.project = result.shown;
    const verified =
      developer &&
      !approvingDeveloper &&
      verifiedGrant(folder ?? '', { ...defaults, developer }, result.path);
    if (folder && developer && !approvingDeveloper && !verified)
      error(
        409,
        'Developer Mode approval is out of date. Enable Developer Mode again to refresh it.'
      );
    if (
      developer &&
      folder &&
      defaults.choice &&
      (defaults.choice.mode === 'auto' ||
        (!defaults.choice.mode && developer.scope === 'folder')) &&
      ((isolated === true && result.kind === 'code') ||
        (isolated === false && developer.scope === 'folder'))
    ) {
      if (
        verified &&
        Array.isArray(developer.connections) &&
        developer.connections.every((k) => typeof k === 'string' && /^[a-f0-9]{64}$/.test(k))
      )
        defaults.developer = { ...developer, identity: verified };
    }
  }
  if (checkoutSetup !== undefined) {
    if (!folder || !defaults.project || !validCheckoutSetup(checkoutSetup)) error(400);
    const access = await (await memory()).getSetting<AccessChoice>('access');
    const root = addable(defaults.project, access);
    if (!root.ok || root.kind !== 'code') error(400);
    const identity = folderIdentity(folder, root.path, undefined, false, checkoutSetup.identity);
    if (!identity) error(409);
    defaults.checkoutSetup = { ...checkoutSetup, identity };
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
  if (nativeFiles !== undefined) {
    if (
      !defaults.development ||
      (!approvingDeveloper && defaults.developer?.scope !== 'folder') ||
      !Array.isArray(nativeFiles) ||
      !nativeFiles.length ||
      new Set(nativeFiles).size !== nativeFiles.length
    )
      error(400);
    const allowed = launchFiles(asSetup(defaults.development));
    if (nativeFiles.some((f) => !allowed.includes(f))) error(400);
    defaults.nativeFiles = nativeFiles;
  }
  return defaults;
}

// Old folder settings can still contain a persistent override. Keep the model and project.
export function safeFolderDefaults({ mcp: _grants, ...defaults }: FolderDefaults): FolderDefaults {
  const choice = defaults.choice;
  if (choice?.override?.effort !== 'persistent') return defaults;
  return { ...defaults, choice: { ...choice, override: { ...choice.override, effort: '' } } };
}

export async function folderDefaults(id: string) {
  return safeFolderDefaults(await storedDefaults(id));
}

async function storedDefaults(id: string) {
  const db = (await memory()).db;
  const r = await db.query<{ value: FolderDefaults | null }>(
    'select s.value from chat_folders f left join settings s on s.key=$2 where f.id=$1',
    [id, folderKey(id)]
  );
  if (!r.rows.length) error(404);
  return r.rows[0].value ?? {};
}

// Add only the binding reviewed by the user. Replacing a credential or its
// executable changes the binding. Do not restart the session that just saved it.
export async function rememberDeveloperCli(
  id: string,
  identity: string,
  file: string,
  row: import('../credentials.ts').Credential,
  expectedPin?: string
) {
  if (row.folder !== id || row.chat || !row.keychain || !row.variables?.length) return;
  const { binding } = await import('./ai/native-work.ts');
  const { executablePin, projectToolPin } = await import('./live/cli-trust.ts');
  const { cliTarget } = await import('../credentials.ts');
  if (file !== cliTarget(row.target)[0]) return;
  const mem = await memory();
  const access = await mem.getSetting<AccessChoice>('access');
  return mem.db.transaction(async (tx) => {
    await tx.query('select id from chat_folders where id=$1 for update', [id]);
    const { rows } = await tx.query<{ value: FolderDefaults }>(
      'select value from settings where key=$1 for update',
      [folderKey(id)]
    );
    const defaults = rows[0]?.value;
    const grant = defaults?.developer;
    if (
      !defaults?.project ||
      defaults.connectors === false ||
      grant?.scope !== 'folder' ||
      !identity
    )
      return;
    const root = addable(defaults.project, access);
    if (
      !root.ok ||
      !developerIdentityMatches(identity, id, root.path, undefined, defaults.isolated === false) ||
      !verifiedGrant(id, defaults, root.path)
    )
      return;
    const pin = row.projectToolPin
      ? projectToolPin(file, root.path)
      : executablePin(file, root.path);
    if (
      !pin ||
      (row.projectToolPin && pin !== row.projectToolPin) ||
      (expectedPin && pin !== expectedPin)
    )
      return;
    const key = binding(file, row, pin);
    if (!grant.connections.includes(key)) {
      grant.connections.push(key);
      await tx.query('update settings set value=$2::jsonb where key=$1', [
        folderKey(id),
        JSON.stringify(defaults)
      ]);
    }
    return grant.connections;
  });
}

// Only an explicit settings or native access confirmation can create trust.
export async function saveDefaults(
  id: string,
  raw: unknown,
  expected?: FolderDefaults,
  approveDeveloper?: { identity?: string; connections: string[] },
  applyToChat?: (tx: Tx, next: FolderDefaults) => Promise<void>
) {
  const defaults = await checkDefaults(raw, id, !!approveDeveloper);
  if (approveDeveloper) {
    const { macCommandsAvailable } = await import('./live/mac-command.ts');
    if (
      !macCommandsAvailable() ||
      !defaults.project ||
      defaults.isolated === undefined ||
      !defaults.choice ||
      (defaults.choice.mode && defaults.choice.mode !== 'auto')
    )
      error(400);
    const access = await (await memory()).getSetting<AccessChoice>('access');
    const root = addable(defaults.project, access);
    if (!root.ok || (defaults.isolated && root.kind !== 'code')) error(400);
    if (!defaults.choice.mode) defaults.choice = await checkedChoice(defaults.choice, false, true);
    const identity = folderIdentity(
      id,
      root.path,
      undefined,
      defaults.isolated === false,
      approveDeveloper.identity
    );
    if (!identity) error(approveDeveloper.identity ? 409 : 400);
    defaults.developer = { scope: 'folder', identity, connections: approveDeveloper.connections };
  }
  const setup = defaults.checkoutSetup;
  if (
    setup &&
    (setup.links.length || setup.command || setup.cargoTarget) &&
    (!defaults.isolated || defaults.developer?.identity !== setup.identity)
  )
    error(400);
  const mem = await memory();
  const db = mem.db;
  const project =
    defaults.project &&
    defaults.developer &&
    addable(defaults.project, await mem.getSetting<AccessChoice>('access'));
  const { previous: old, migrated } = await db.transaction(async (tx) => {
    const result = await tx.query<{ value: FolderDefaults | null }>(
      'select s.value from chat_folders f left join settings s on s.key=$2 where f.id=$1 for update of f',
      [id, folderKey(id)]
    );
    if (!result.rows.length) error(404);
    const previous = result.rows[0].value;
    if (previous?.mcp) defaults.mcp = previous.mcp;
    const prior = previous?.developer;
    const migrated =
      prior &&
      defaults.developer &&
      prior.identity !== defaults.developer.identity &&
      project &&
      project.ok &&
      previous.isolated === defaults.isolated &&
      verifiedGrant(id, previous, project.path) === defaults.developer.identity;
    if (
      defaults.developer &&
      !approveDeveloper &&
      (!prior ||
        (!migrated && prior.identity !== defaults.developer.identity) ||
        prior.scope !== defaults.developer.scope ||
        JSON.stringify(prior.connections) !== JSON.stringify(defaults.developer.connections))
    )
      error(409);
    if (
      expected &&
      JSON.stringify(safeFolderDefaults(result.rows[0].value ?? {})) !== JSON.stringify(expected)
    )
      error(409);
    await applyToChat?.(tx, defaults);
    if (
      !defaults.mcp &&
      !defaults.choice &&
      !defaults.maxConcurrentWorkers &&
      !defaults.teamLogins &&
      !defaults.project &&
      defaults.isolated === undefined &&
      defaults.connectors === undefined &&
      defaults.inheritDeveloper === undefined
    )
      await tx.query('delete from settings where key=$1', [folderKey(id)]);
    else
      await tx.query(
        'insert into settings(key,value) values ($1,$2::jsonb) on conflict(key) do update set value=excluded.value',
        [folderKey(id), JSON.stringify(defaults)]
      );
    // Saved previews and preferred logins are checked at launch. Neither
    // changes the access of an already reviewed team.
    if (
      !isDeepStrictEqual(
        { ...previous, development: undefined, teamLogins: undefined, teamModels: undefined },
        { ...defaults, development: undefined, teamLogins: undefined, teamModels: undefined }
      )
    )
      revokeWorkerPermissions([id]);
    return { previous, migrated };
  });
  const agents = new Set([
    ...Object.keys(old?.agentNotes ?? {}),
    ...Object.keys(defaults.agentNotes ?? {})
  ]);
  const changedNotes = [...agents].filter(
    (key) => old?.agentNotes?.[key] !== defaults.agentNotes?.[key]
  );
  if (changedNotes.length)
    await (await import('./coordination.ts')).invalidateAgentCoordination(changedNotes, id);
  (await import('./live/session-events.ts')).sessionChanged();
  if (
    old?.inheritDeveloper !== defaults.inheritDeveloper ||
    old?.project !== defaults.project ||
    old?.isolated !== defaults.isolated ||
    old?.choice?.mode !== defaults.choice?.mode ||
    !!old?.developer !== !!defaults.developer
  )
    (await import('./live/session.ts')).revokeInherited(id);
  if (migrated && old?.developer && defaults.developer) {
    (await import('./live/session.ts')).upgradeDeveloper(
      old.developer.identity,
      defaults.developer.identity
    );
    old.developer.identity = defaults.developer.identity;
  }
  if (JSON.stringify(old?.developer) !== JSON.stringify(defaults.developer)) {
    if (old?.developer) (await import('./live/session.ts')).revokeDeveloper(old.developer.identity);
    await logApproval(null, 'native-work', defaults.developer ? 'allowed' : 'revoked', 'folder');
  }
  if (!!old?.checkoutSetup?.docs !== !!setup?.docs)
    await logApproval(null, 'file-saving', setup?.docs ? 'allowed' : 'revoked', 'folder');
  if (old?.checkoutSetup?.command !== setup?.command)
    await logApproval(null, 'mac-command', setup?.command ? 'allowed' : 'revoked', 'folder');
  if (JSON.stringify(old?.nativeFiles) !== JSON.stringify(defaults.nativeFiles)) {
    (await import('./live/preview-files.ts')).releaseNativeFiles(id);
    await logApproval(
      null,
      'development-environment',
      defaults.nativeFiles ? 'allowed' : 'revoked',
      'folder'
    );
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
  return safeFolderDefaults(defaults);
}

// Only bind Auto to a project when both were chosen together. startAuto rechecks
// isolation, access and the exact project before creating a worktree.
export function chatDefaults(defaults: FolderDefaults) {
  const { choice, project, isolated } = defaults;
  if (choice?.mode !== 'auto' || !project || (isolated === false && !defaults.developer))
    return defaults;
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
