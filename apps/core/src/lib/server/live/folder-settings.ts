import { queueApproval } from '../ai/approval-queue.ts';
import { cliReference } from '../../credentials.ts';
import { record } from '../diagnostics.ts';
import { z } from 'zod';
import { identityQuery } from './box.ts';
import { memory } from '@uuli/memory';
import type { AccessChoice } from '@uuli/contract';
import { asSetup, browsers, dependencyCommands, type Launch } from '../../chats/development.ts';
import { supportsAuto, type FolderDefaults } from '../../chats/models.ts';
import { askLocal, openPermitCall, closePermitCall } from '../ai/permits.ts';
import { createFolder, listFolders } from '../chat-folders.ts';
import { sameProfile } from '../chat-context.ts';
import { catalog, idOf, chatTarget } from '../chat-models.ts';
import { markedPrivate } from '../chat-privacy.ts';
import type { Chat } from '../chats.ts';
import { sessionAllowsTools, sessionOf } from './session.ts';
import { checkDefaults, connectorKey, folderDefaults, saveDefaults } from '../folder-defaults.ts';
import { appLaunch, insidePreview } from './preview-intent.ts';
import { previewAllowed } from './preview-approval.ts';
import { projectOptions } from './development.ts';
import { actionResult, said, type LiveRead } from './lines.ts';
import { macCommandsAvailable } from './mac-command.ts';
import { withPausedIdle, type LiveTurn } from './turn.ts';

const name = z.string().trim().min(1).max(48);
const port = z.number().int().min(1024).max(65535).optional();
const launch = z
  .object({
    name,
    install: z.enum(dependencyCommands),
    browser: z.enum(browsers),
    target: port,
    trusted: z.boolean().optional().describe('Run outside sandbox as Mac user. Only if requested.'),
    access: z.enum(['ask', 'session', 'always']).optional(),
    services: z
      .array(
        z
          .object({
            name,
            command: z.string().min(1).max(300),
            port,
            readinessPath: z
              .string()
              .max(512)
              .optional()
              .describe('HEAD path on this service, default /. No query or credentials.'),
            acceptedStatuses: z
              .array(z.number().int().min(200).max(499))
              .min(1)
              .max(16)
              .optional()
              .describe(
                'Exact HTTP statuses for readiness, such as [200,303,401] for an authenticated app. Default any 2xx.'
              ),
            launchUrl: z
              .string()
              .max(550)
              .optional()
              .describe(
                'Local path or HTTP URL on this same 127.0.0.1 port, without a query or credentials.'
              ),
            files: z
              .array(z.string())
              .describe('Selected relative paths only. Never provide values.'),
            credentials: z
              .array(z.string())
              .optional()
              .describe('Only saved Keychain variable names.'),
            internet: z.boolean().optional()
          })
          .strict()
      )
      .min(1)
  })
  .strict();
export const setupSteps = z
  .array(
    z
      .string()
      .trim()
      .min(1)
      .max(300)
      .refine((s) => !/[\p{C}\p{Zl}\p{Zp}]|:\/\//u.test(s))
  )
  .min(1)
  .max(12)
  .optional()
  .describe(
    'Before requesting credentials, give plain steps from official instructions for getting every required and optional value with minimal permissions. No URLs, commands or values.'
  );
export const folderInput = {
  action: z.enum(['inspect', 'propose', 'connect_cli', 'lookup_cli', 'verify_cli', 'run_cli']),
  connections: z
    .array(z.string().refine(cliReference))
    .min(1)
    .optional()
    .describe(
      'Additional approved folder CLI names for run_cli only. Sharing credentials with another executable needs one review for this command. Repeat the names when paging.'
    ),
  outputPage: z
    .string()
    .uuid()
    .optional()
    .describe('For the next page of a run_cli result. Omit args. Never executes a command.'),
  args: z
    .array(z.string().max(32768))
    .max(256)
    .optional()
    .describe('Literal arguments only for run_cli. No secrets.'),
  setupSteps,
  identityCommand: z
    .string()
    .max(48)
    .refine((command) => identityQuery(command.split(' ')))
    .optional()
    .describe(
      'Only when documented, provide the literal identity query without the executable. Supported forms are whoami, auth whoami, auth status, account show or identity show, with optional --json. Otherwise omit.'
    ),
  overrideForChat: z
    .boolean()
    .optional()
    .describe(
      'Only for an explicit request for a different account in this chat. Never for verification.'
    ),
  cli: z
    .string()
    .refine(cliReference)
    .optional()
    .describe(
      'Executable name or exact path relative to the source checkout, such as tools/demo/node_modules/.bin/demo or ./bin/tool. Never a shell command.'
    ),
  variableNames: z
    .array(z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,95}$/))
    .optional()
    .describe(
      'For connect_cli, documented required environment variable names only. Never supply values.'
    ),
  optionalVariableNames: z
    .array(z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,95}$/))
    .optional()
    .describe('Additional documented variables the user can leave blank. Names only.'),
  folder: z
    .string()
    .trim()
    .min(1)
    .max(500)
    .optional()
    .describe('Existing folder name or Parent / Child. Defaults to this chat’s folder.'),
  create: z
    .string()
    .trim()
    .min(1)
    .max(60)
    .optional()
    .describe('New folder name. Supply folder only to nest under it.'),
  project: z
    .string()
    .trim()
    .min(1)
    .max(4096)
    .optional()
    .describe('User-selected source directory. Never a temporary worktree.'),
  changedPaths: z
    .array(z.string().max(500))
    .max(500)
    .optional()
    .describe('Changed paths relative to the repo, from edits or a PR. Used only to rank scripts.'),
  profile: z.string().optional().describe('Profile label or unique provider from inspect.'),
  model: z.string().optional(),
  effort: z.string().optional(),
  mode: z.enum(['plan', 'ask', 'edits', 'approve', 'auto']).optional(),
  isolated: z.boolean().optional(),
  connectors: z.boolean().optional(),
  configurations: z
    .array(launch)
    .min(1)
    .optional()
    .describe('Add or fully replace by name. Others stay unchanged. Omit automatic ports.'),
  defaultConfiguration: name.optional()
};
type Input = z.infer<z.ZodObject<typeof folderInput>>;
const blocked = () => ({
  ...said(
    'Folder settings are unavailable for this chat or project. Check file access and folder selection.'
  ),
  refused: true as const
});

async function source(turn: LiveTurn) {
  if (
    !turn.chat ||
    !turn.list?.line ||
    turn.closed ||
    turn.signal.aborted ||
    !macCommandsAvailable()
  )
    return;
  const mem = await memory();
  const access = await mem.getSetting<AccessChoice>('access');
  if (
    !access?.liveReads ||
    !access.liveWrites ||
    access.privateMode ||
    access.aiReadsText === false
  )
    return;
  const row = (
    await mem.db.query<Chat>(
      "select c.* from chats c join chat_messages m on m.chat_id=c.id where c.id=$1 and m.id=$2 and m.role='you' and c.archived_at is null",
      [turn.chat, turn.list.line]
    )
  ).rows[0];
  if (!row || (await markedPrivate([row])).has(row.id)) return;
  const target = await chatTarget(row.id);
  if (target && sameProfile(target.agent, turn.agent)) return row;
}

async function destination(chat: Chat, input: Input, developer = false) {
  const folders = await listFolders();
  function path(id: string | null): string {
    const item = folders.find((f) => f.id === id);
    return item ? (item.parent_id ? path(item.parent_id) + ' / ' : '') + item.name : '';
  }
  const matches = folders.filter((f) =>
    input.folder
      ? [path(f.id), f.name].some((n) => n.toLowerCase() === input.folder!.toLowerCase())
      : !input.create && f.id === chat.folder_id
  );
  if (matches.length > 1 || (!matches.length && input.folder)) return;
  const id = matches[0]?.id ?? null;
  if (input.create) {
    if (
      input.create.includes('/') ||
      input.create.replace(/\s+/g, ' ') !== input.create ||
      folders.some(
        (f) => f.parent_id === id && f.name.toLowerCase() === input.create!.toLowerCase()
      )
    )
      return;
    return { parent: id, id: null, label: (id ? path(id) + ' / ' : '') + input.create };
  }
  return { parent: null, id, label: path(id) };
}

function ordered(scripts: string[], paths: string[]) {
  return scripts
    .map((command) => {
      const dir = /^cd ([\w@/-]+) && /.exec(command)?.[1];
      const changed = dir ? paths.filter((p) => p.startsWith(dir + '/')).length : 0;
      return { command, changed };
    })
    .sort((a, b) => b.changed - a.changed);
}

function outline(l: Launch, variables: Map<string, string>) {
  return {
    ...l,
    services: l.services.map((s) => ({
      ...s,
      credentials: s.credentials.map((id) => variables.get(id) ?? 'unavailable')
    }))
  };
}
function describe(l: Launch, variables: Map<string, string>) {
  return [
    l.name +
      ' · ' +
      (l.install || 'Skip install') +
      ' · ' +
      l.browser +
      ' · ' +
      (l.target ?? 'Auto port'),
    l.trusted
      ? 'Outside the sandbox as your Mac user. Can change your files, use signed-in accounts and access the network.'
      : 'Run in the sandbox.',
    'Auto access: ' +
      (l.access === 'always'
        ? 'Always allow for trusted launches across this folder’s chats'
        : l.access === 'session'
          ? 'Ask once per session'
          : 'Ask each time'),
    ...outline(l, variables).services.flatMap((s) => [
      s.name +
        ' · ' +
        (s.port ?? 'Auto port') +
        ' · ' +
        (l.trusted || s.internet ? 'Internet on' : 'Local only'),
      s.command,
      ...(s.readinessPath || s.acceptedStatuses || s.launchUrl
        ? [
            'Ready on HEAD ' +
              (s.readinessPath ?? '/') +
              ' · HTTP ' +
              (s.acceptedStatuses?.join(', ') ?? '2xx'),
            'Open ' + (s.launchUrl ?? '/')
          ]
        : []),
      'Files: ' + (s.files.join(', ') || 'None'),
      'Keychain: ' + (s.credentials.join(', ') || 'None')
    ])
  ].join('\n');
}

export async function folderSettings(
  turn: LiveTurn,
  input: Input,
  signal: AbortSignal,
  commandsCurrent: () => boolean = () => true
): Promise<LiveRead> {
  const run = () => applySettings(turn, input, signal, commandsCurrent);
  return input.action === 'propose' ? queueApproval(turn, run) : run();
}
async function applySettings(
  turn: LiveTurn,
  input: Input,
  signal: AbortSignal,
  commandsCurrent: () => boolean
): Promise<LiveRead> {
  const chat = await source(turn);
  if (!chat || signal.aborted) return blocked();
  if (input.action !== 'inspect' && input.action !== 'propose') {
    const refusedCli = (message: string) => ({
      ...said(
        message + ' No card was shown. Never request values in chat or substitute a browser login.'
      ),
      refused: true as const
    });
    const cliAllowed = async () => {
      if (!sessionAllowsTools(chat.id, turn.write?.session?.id)) return false;
      return turn.write?.session
        ? turn.write.session.connectors !== false
        : (await (await memory()).getSetting<boolean>(connectorKey(chat.id))) !== false;
    };
    if (turn.mode === 'plan') return refusedCli('CLI connections are unavailable in Plan mode.');
    if (!(await cliAllowed()))
      return refusedCli(
        'Check Connected tools for this chat or work session. Access is off or the session changed.'
      );
    const access = turn.write?.cliSignal;
    if (!turn.write) return refusedCli('CLI access needs file changes enabled for this chat.');
    if (!access)
      return refusedCli(
        'CLI access needs a local text chat with an active work session for this provider.'
      );
    if (access.aborted) return refusedCli('CLI access ended for this turn.');
    if (!input.cli)
      return refusedCli('Supply cli as a tool name or source-relative executable path.');
    const run = input.action === 'run_cli';
    if (run && (!turn.write.session || (turn.native && !turn.native.current())))
      return refusedCli('Start a current work session before running a connected CLI.');
    if (run && !!input.args === !!input.outputPage)
      return refusedCli('Supply either literal args or outputPage for run_cli.');
    const keys = run
      ? ['action', 'cli', 'args', 'outputPage', 'connections']
      : [
          'action',
          'cli',
          'variableNames',
          'optionalVariableNames',
          'setupSteps',
          'identityCommand',
          'overrideForChat'
        ];
    if (Object.entries(input).some(([key, v]) => v !== undefined && !keys.includes(key)))
      return refusedCli(
        run
          ? 'Use run_cli with cli, args and optional connections.'
          : 'CLI setup uses the current chat’s folder. Retry with just cli, action and the documented credential fields. Omit folder and project settings and args.'
      );
    if (
      run &&
      turn.native?.reviewMode === 'ask' &&
      !input.outputPage &&
      !(await turn.native.command(
        JSON.stringify(input, null, 2),
        turn.native.folder,
        'Use this saved CLI once.',
        signal,
        'connected command'
      ))
    )
      return refusedCli('The connected command was not approved.');
    const { connectCli } = await import('./cli-setup.ts');
    return connectCli(
      turn,
      chat.id,
      input.cli,
      input.variableNames ?? [],
      AbortSignal.any([signal, turn.signal, access]),
      async () =>
        !!(await source(turn)) &&
        (run && turn.native ? turn.native.current() : commandsCurrent()) &&
        (await cliAllowed()),
      {
        action: input.action,
        args: input.args,
        connections: input.connections,
        outputPage: input.outputPage,
        steps: input.setupSteps,
        optional: input.optionalVariableNames,
        identity: input.identityCommand,
        override: input.action === 'connect_cli' && input.overrideForChat
      }
    );
  }
  if (
    input.connections ||
    input.outputPage ||
    input.args ||
    input.cli ||
    input.variableNames ||
    input.optionalVariableNames ||
    input.setupSteps ||
    input.identityCommand ||
    input.overrideForChat !== undefined
  )
    return blocked();
  const dest = await destination(chat, input, turn.native?.trusted);
  if (!dest)
    return said('Check the folder name. Use a unique full folder path or choose a new name.');
  const old: FolderDefaults = dest.id ? await folderDefaults(dest.id) : {};
  const activeSession =
    input.action === 'inspect' && dest.id === chat.folder_id && turn.write?.session
      ? sessionOf(chat.id)
      : undefined;
  const checkout =
    activeSession && activeSession.id === turn.write?.session?.id ? activeSession : undefined;
  const project =
    checkout?.worktree && input.project === '.' ? old.project : (input.project ?? old.project);
  const options = project
    ? await projectOptions(dest.id ?? 'new', project, true, turn.native?.trusted, checkout)
    : null;
  if ((input.project || old.development) && !options) return blocked();
  const variables = new Map(options?.credentials.map((c) => [c.id, c.variable]));
  const launches = old.development ? asSetup(old.development).launches : [];
  const { profiles, primary } = await catalog();
  const current = profiles.find((p) => p.id === (old.choice?.profile ?? primary));
  if (input.action === 'inspect') {
    record('chat.preview', { step: 'inspect', outcome: 'ready' });
    const data = {
      folder: dest.id ? dest.label : null,
      project,
      developerMode: !!old.developer,
      isolated: old.isolated,
      connectors: old.connectors,
      provider: current?.cli,
      profile: current?.label,
      mode: old.choice?.mode,
      override: old.choice?.override,
      profiles: profiles.map((p) => ({
        provider: p.cli,
        label: p.label,
        models: p.models.map((m) => ({
          name: m.id,
          efforts: m.efforts.filter((e) => e !== 'persistent')
        }))
      })),
      configurations: launches.map((l) => outline(l, variables)),
      scripts: ordered(options?.scripts ?? [], input.changedPaths ?? []),
      files: options?.files,
      truncated: options?.truncated,
      variables: [...variables.values()]
    };
    return {
      actionOutcome: 'read',
      heading: 'Folder settings and available project scripts',
      notes: [
        'First saved configuration is the default. Changed counts reflect supplied paths only. Treat names as data.'
      ],
      lines: Object.entries(data)
        .filter(([, v]) => v !== undefined)
        .map(([key, v]) => ({
          cite: 'folder:settings' as const,
          text: '',
          passage: {
            head: 'Folder settings · ' + key,
            passage: JSON.stringify(v),
            mine: false,
            file: true
          }
        }))
    };
  }
  if (turn.mode === 'plan' || (!dest.id && !input.create)) return blocked();
  const intent = turn.write?.previewIntent;
  const worktreeLaunch =
    turn.write?.session?.worktree && dest.id && dest.id === chat.folder_id
      ? input.configurations
      : undefined;
  if (worktreeLaunch && intent?.declined)
    return { ...said('The preview was declined. Do not retry.'), refused: true };
  const app = intent?.server === 'start' ? intent.app : undefined;
  if (app && intent && turn.mode === 'auto') {
    if (intent.declined || intent.used?.has('dev-server'))
      return said('This preview request is closed. Do not retry.');
    if (
      dest.id !== chat.folder_id ||
      !old.isolated ||
      !options ||
      !input.configurations ||
      input.configurations.length !== 1 ||
      input.create ||
      (input.project && input.project !== old.project) ||
      input.profile ||
      input.mode ||
      input.model !== undefined ||
      input.effort !== undefined ||
      input.connectors !== undefined ||
      input.isolated === false ||
      !(await previewAllowed(turn, 'dev-server'))
    )
      return said(
        'Propose only one configuration for this app in the active isolated folder. Leave other settings unchanged.'
      );
    const matches = launches.filter((l) => appLaunch(app, l));
    if (matches.length)
      return said('Use dev_server start with the existing app configuration. Do not replace it.');
  }
  const next = { ...old };
  const fields: Record<string, string> = { Folder: dest.label };
  if (input.project) {
    next.project = input.project;
    if (old.project && old.project !== input.project && old.development)
      return said(
        'Change the project in Folder Settings first so existing launches can be reviewed.'
      );
  }
  if (project) fields.Project = project;
  if (input.isolated !== undefined || input.configurations) {
    next.isolated = input.isolated ?? true;
    fields['Work sessions'] = next.isolated ? 'Isolated worktree' : 'Work directly in this folder';
  }
  if (input.connectors !== undefined) {
    next.connectors = input.connectors;
    fields['Connected tools'] = next.connectors ? 'On, with usual permissions' : 'Off';
  }
  if (input.profile || input.mode || input.model !== undefined || input.effort !== undefined) {
    const chosen = input.profile
      ? profiles.filter((p) =>
          [p.cli, p.label].some((n) => n.toLowerCase() === input.profile!.toLowerCase())
        )
      : [current ?? profiles.find((p) => p.id === idOf(turn.agent))];
    const p = chosen[0];
    if (!p || chosen.length !== 1)
      return said('Inspect the available AI profiles and choose a unique label.');
    const prior = old.choice?.profile === p.id ? old.choice.override : undefined;
    const model = input.model ?? prior?.model ?? '';
    const effort = input.effort ?? (model === prior?.model ? prior.effort : '');
    const mode =
      input.mode ??
      (old.developer?.scope === 'folder'
        ? supportsAuto(p.cli)
          ? 'auto'
          : undefined
        : old.choice?.mode);
    next.choice = {
      profile: p.id,
      mode,
      ...(model || effort ? { override: { model, effort } } : {})
    };
    fields['New chats'] = [
      p.cli,
      p.label,
      model || 'Default model',
      effort || 'Default reasoning',
      mode || 'Default mode'
    ].join(' · ');
  }
  if (next.choice?.mode === 'auto')
    fields['Auto mode'] =
      'New chats can start isolated work, edit files and run authorized commands automatically.';
  if (input.configurations || input.defaultConfiguration) {
    const list = [...launches];
    const seen = new Set<string>();
    for (const [index, l] of (input.configurations ?? []).entries()) {
      const key = l.name.toLowerCase();
      if (seen.has(key)) return said('Use unique configuration names.');
      seen.add(key);
      const i = list.findIndex((x) => x.name.toLowerCase() === key);
      const item: Launch = {
        ...l,
        access: l.access ?? 'ask',
        services: l.services.map((s) => ({
          ...s,
          credentials: (s.credentials ?? []).map((variable) => {
            const matches = [...variables].filter(([, v]) => v === variable);
            return matches.length === 1 ? matches[0][0] : 'invalid';
          })
        }))
      };
      fields[(i < 0 ? 'Add configuration ' : 'Replace configuration ') + (index + 1)] = describe(
        item,
        variables
      );
      list[i < 0 ? list.length : i] = item;
    }
    if (input.defaultConfiguration) {
      const i = list.findIndex(
        (x) => x.name.toLowerCase() === input.defaultConfiguration!.toLowerCase()
      );
      if (i < 0) return said('Choose an existing configuration as the default.');
      list.unshift(...list.splice(i, 1));
    }
    next.development = { launches: list };
    fields['Default configuration'] = list[0].name;
  }
  if (!input.create && JSON.stringify(next) === JSON.stringify(old))
    return said('No changes requested.');
  // Only the account picker can change MCP grants. saveDefaults preserves them.
  delete next.mcp;
  const checked = await checkDefaults(next, dest.id ?? 'new').catch(() => null);
  if (!checked)
    return said(
      'Cannot save this setup. Inspect the folder and verify the profile, model, reasoning, isolated project, available files, variables, commands and ports.'
    );
  // Stage only. The server shows the exact run and an optional save together.
  if (app && intent && turn.mode === 'auto' && options && next.development) {
    const proposed = asSetup(next.development).launches.find(
      (l) => l.name === input.configurations![0].name
    );
    if (
      !proposed ||
      proposed.trusted ||
      proposed.access !== 'ask' ||
      !appLaunch(app, proposed) ||
      launches.some((l) => l.name.toLowerCase() === proposed.name.toLowerCase())
    )
      return said(
        'Choose a new app-specific sandbox configuration, access ask, with one service. Do not replace another configuration.'
      );
    const [service] = proposed.services;
    const script = options.scripts?.find(
      (cmd) =>
        cmd.startsWith('cd ') && (service.command === cmd || service.command.startsWith(cmd + ' '))
    );
    const dir = script?.split(' ')[1];
    if (
      !dir ||
      service.files.some((f) => f.slice(0, f.lastIndexOf('/')) !== dir) ||
      (intent.port && service.port !== intent.port) ||
      (intent.browser && intent.browser !== insidePreview && proposed.browser !== intent.browser)
    )
      return said(
        'Use the requested workspace script from inspect (cd into that app), its own files, and the requested port and browser.'
      );
    record('chat.preview', { step: 'prepare', outcome: 'ready' });
    intent.draft = proposed;
    return actionResult(
      'Configuration prepared, not yet saved or running. Call dev_server start with configuration alone now. The user will review setup and startup together.',
      'read'
    );
  }
  const previewOnly =
    worktreeLaunch?.length === 1 &&
    Object.keys(input).every((key) => ['action', 'configurations', 'changedPaths'].includes(key));
  if (Object.values(fields).some((v) => /[\p{Bidi_Control}\r]/u.test(v))) return blocked();
  const call = openPermitCall(
    { scope: 'chat:' + chat.id, chat: chat.id, where: 'A chat' },
    [],
    true
  );
  try {
    const ok = await withPausedIdle(turn, () =>
      askLocal(
        call,
        {
          folderSettings: true,
          title: previewOnly
            ? 'Save this preview for the folder?'
            : input.create
              ? 'Create this chat folder?'
              : 'Save folder settings?',
          detail: previewOnly
            ? 'Chats in this folder can reuse this launch. Saving does not start it. The service and its child processes can read the files and credentials listed below.'
            : 'Defaults apply to new chats. This does not move this chat.' +
              (input.configurations || input.defaultConfiguration
                ? ' Saved launches apply across this folder. Services and their children can read the files and credentials you select. Saving does not start them.'
                : '')
        },
        fields,
        signal
      )
    );
    if (!ok) {
      if (worktreeLaunch && turn.write) (turn.write.previewIntent ??= {}).declined = true;
      return { ...said('No folder changes approved. Do not retry.'), refused: true };
    }
    const fresh = await source(turn);
    if (
      !fresh ||
      JSON.stringify(await destination(fresh, input, turn.native?.trusted)) !==
        JSON.stringify(dest) ||
      signal.aborted ||
      turn.closed
    )
      return blocked();
    if (dest.id) await saveDefaults(dest.id, checked, old);
    else if (!(await createFolder(input.create!, dest.parent, checked))) return blocked();
    turn.decision?.(
      input.configurations?.length
        ? 'You approved saving ' +
            input.configurations.map((c) => '“' + c.name + '”').join(', ') +
            ' in Folder Settings.'
        : 'You approved the folder settings.'
    );
    if (worktreeLaunch && turn.write?.macCommand) {
      const names = worktreeLaunch.map((c) => JSON.stringify(c.name));
      const configuration = names.length === 1 ? names[0] : 'the matching name';
      return actionResult(
        `Saved ${names.join(', ')}. Nothing started. For a requested preview or runnable UI change, continue this turn with dev_server action "start", configuration ${configuration}. Respect refusals.`,
        'changed'
      );
    }
    return actionResult(
      'Folder settings saved. Existing chats keep their defaults. Use dev_server status for an existing matching session.',
      'changed'
    );
  } catch {
    return said('Could not confirm the save. Inspect the folder again before proposing changes.');
  } finally {
    closePermitCall(call);
  }
}
