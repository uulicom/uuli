import { profileLabelFor } from '@uuli/funnel';
import { isProvider, providers, type ProviderCapabilities } from '../../chats/providers.ts';
import { reconnectService, stillConfigured } from '../agent-tools.ts';
import { serviceName, type LoginTarget } from './connector-login.ts';
import { chatAccess, sameProfile } from '../chat-context.ts';
import { createHash } from 'node:crypto';
import type { AccessChoice, AgentChoice } from '@uuli/contract';
import { memory } from '@uuli/memory';
import { isSandboxed } from '@uuli/platform';
import { fullTextAllowed, sharingSignal } from '../mcp-grants.ts';
import { openMatcher } from '../gate/match.ts';
import { record } from '../diagnostics.ts';
import { sessionOf, sessionAllowsTools } from '../live/session.ts';
import {
  askChatSetup,
  askLocal,
  decide,
  NOT_ALLOWED,
  type ConnectionPermission,
  type PermitCall
} from './permits.ts';

export type Driver = Exclude<ProviderCapabilities['transport'], 'cli' | 'local-http'>;
export interface Preview {
  driver: Driver;
  profile: string;
  connectors: boolean;
  keychain?: boolean;
  permissions?: Record<string, { label: string; chatOnly: boolean }>;
  grants?: Record<string, { label: string; host: string }>;
  localPrograms?: Record<string, string>;
  autoTools?: boolean;
}

// The desktop shell supplies resources to both builds. Fresh Start must never
// fall through to the installed Mac path, even if its resources are present.
export function chatToolsAvailable(env = process.env, os = process.platform) {
  if (env.UULI_APP !== '1' || env.UULI_SCAN_HOME || env.UULI_SANDBOX === '1') return false;
  if (env.VITE_UULI_DESKTOP_DEV !== undefined)
    return !import.meta.env?.PROD && env.VITE_UULI_DESKTOP_DEV === 'daily';
  return os === 'darwin' && !!env.UULI_RESOURCES && !isSandboxed(env);
}

// Transport selection is independent of tool grants and the desktop connection settings.
export function inlineDriver(agent: AgentChoice): Preview | null {
  if (!isProvider(agent.cli)) return null;
  const driver = providers[agent.cli].transport;
  if (driver === 'cli' || driver === 'local-http') return null;
  if (agent.cli === 'claude' && process.env.CLAUDE_CODE_OAUTH_TOKEN) return null;
  return {
    driver,
    profile: agent.profileDir ?? '',
    connectors: false
  };
}

export function availableDriver(agent?: AgentChoice | null): Driver | null {
  if (!chatToolsAvailable()) return null;
  return agent ? (inlineDriver(agent)?.driver ?? null) : null;
}

export const PREVIEW_SETTING = 'chatDriverPreview';

// Use the same key in Settings and the composer, even after switching the main AI.
// Keep the key format already used for secondary logins.
export function previewKey(agent: Pick<AgentChoice, 'cli' | 'profileDir'>) {
  return (
    PREVIEW_SETTING +
    ':' +
    createHash('sha256')
      .update(JSON.stringify([agent.cli, agent.profileDir || undefined]))
      .digest('hex')
  );
}

// Skill access can be saved without enabling a driver or a connected service.
export const skillKey = (agent: AgentChoice) => previewKey(agent) + ':skills';

export async function clearPreviews(keep?: AgentChoice) {
  if (keep) await chatPreview(keep);
  await (
    await memory()
  ).db.query('delete from settings where (key=$1 or key like $2) and key not in ($3,$4,$5)', [
    PREVIEW_SETTING,
    PREVIEW_SETTING + ':%',
    keep ? previewKey(keep) : '',
    keep ? skillKey(keep) : '',
    keep ? skillKey(keep) + ':runs' : ''
  ]);
}

export async function chatPreview(agent?: AgentChoice | null): Promise<Preview | null> {
  const driver = availableDriver(agent);
  if (!driver || !agent) return null;
  const mem = await memory();
  const access = chatAccess(await mem.getSetting<AccessChoice>('access'));
  if (access?.privateMode || !sameProfile(access?.agent, agent)) return null;
  const key = previewKey(agent);
  const profile = agent.profileDir ?? '';
  const saved = await mem.getSetting<Preview>(key);
  if (saved) return saved.driver === driver && saved.profile === profile ? saved : null;
  // Upgrade an existing primary login once. A more recent profile choice always wins.
  const legacy = await mem.getSetting<Preview>(PREVIEW_SETTING);
  if (legacy?.driver !== driver || legacy.profile !== profile) return inlineDriver(agent);
  await mem.db.query(
    `with old as (delete from settings where key=$1 and value @> $2::jsonb returning value)
     insert into settings (key,value) select $3,value from old on conflict(key) do nothing`,
    [PREVIEW_SETTING, JSON.stringify({ driver, profile }), key]
  );
  const migrated = await mem.getSetting<Preview>(key);
  return migrated?.driver === driver && migrated.profile === profile ? migrated : null;
}

// Grants live inside the selected interactive profile. Switching off tools removes them.
export function scopedPermission(
  agent: AgentChoice,
  chat: string,
  identity: string[],
  label: string,
  active: () => Promise<boolean>
) {
  const id = (chatOnly: boolean) =>
    createHash('sha256')
      .update(JSON.stringify([previewKey(agent), ...identity, chatOnly ? chat : null]))
      .digest('hex');
  async function allowed() {
    if (!(await active())) return false;
    const saved = (await chatPreview(agent))?.permissions;
    return !!(saved?.[id(false)] || saved?.[id(true)]);
  }
  async function save(pending: () => boolean, chatOnly: boolean) {
    const mem = await memory();
    const driver = availableDriver(agent);
    if (!driver || !(await active()) || !pending()) return false;
    return mem.db
      .transaction(async (tx) => {
        if (!pending()) return false;
        const result = await tx.query(
          `update settings set value=jsonb_set(value,'{permissions}',coalesce(value->'permissions','{}'::jsonb) || $2::jsonb)
          where key=$1 and value @> $3::jsonb returning key`,
          [
            previewKey(agent),
            JSON.stringify({ [id(chatOnly)]: { label, chatOnly } }),
            JSON.stringify({ driver, profile: agent.profileDir ?? '', connectors: true })
          ]
        );
        if (!pending()) throw new Error('Permission expired');
        return !!result.rows.length;
      })
      .catch(() => false);
  }
  return { allowed, save };
}

type Recovery = { targets: LoginTarget[]; retry: boolean };

// A model may ask for setup. Only these fixed cards can grant it, one switch at a time.
export async function offerChatSetup(
  chat: string,
  agent: AgentChoice,
  initial: Preview | null,
  loginBlocked: boolean | Recovery,
  stop?: AbortSignal,
  decision?: (text: string) => void
): Promise<'continue' | 'reconnected' | 'login-failed' | 'declined' | 'changed' | 'unavailable'> {
  const driver = availableDriver(agent);
  const needsKeychain = driver === 'codex-app' && !initial?.keychain && !!loginBlocked;
  const recovery =
    initial?.connectors && typeof loginBlocked === 'object' && loginBlocked.targets.length
      ? loginBlocked
      : null;
  if (!driver || (initial?.connectors && !needsKeychain && !recovery)) return 'unavailable';
  const signal = stop ? AbortSignal.any([stop, sharingSignal()]) : sharingSignal();
  const mem = await memory();
  const sessionId = sessionOf(chat)?.id;
  let expected = initial ?? inlineDriver(agent);
  const current = async () => {
    const access = chatAccess(await mem.getSetting<AccessChoice>('access'));
    const saved = await chatPreview(agent);
    return (
      availableDriver(agent) === driver &&
      access?.agent?.cli === agent.cli &&
      access.agent.profileDir === agent.profileDir &&
      (await fullTextAllowed(access, agent)) &&
      saved?.connectors === expected?.connectors &&
      !!saved?.keychain === !!expected?.keychain &&
      sessionAllowsTools(chat, sessionId) &&
      !signal.aborted
    );
  };
  if (recovery && !needsKeychain) {
    const provider = driver === 'codex-app' ? 'Codex' : 'Claude';
    const valid = async () =>
      (await current()) && recovery.targets.every((t) => stillConfigured(agent, t));
    for (const target of recovery.targets) {
      if (!(await valid())) return 'changed';
      const reply = await askChatSetup(
        chat,
        {
          setting: 'connector-reconnect',
          provider,
          service: target.label,
          host: new URL(target.endpoint).hostname,
          retry: recovery.retry
        },
        signal
      );
      if (!(await valid())) return 'changed';
      if (!reply.allow) return 'declined';
      decision?.('Finish signing in to ' + target.label + ' in your browser.');
      const ok = await reconnectService(agent, target, signal, valid);
      if (!(await valid())) return 'changed';
      if (!ok) return 'login-failed';
      decision?.('You reconnected ' + target.label + ' to ' + provider + '.');
    }
    return 'reconnected';
  }
  while (await current()) {
    const setting = !expected?.connectors
      ? 'connectors'
      : loginBlocked && !expected.keychain && driver === 'codex-app'
        ? 'keychain'
        : null;
    if (!setting) return 'continue';
    const reply = await askChatSetup(
      chat,
      { setting, provider: driver === 'codex-app' ? 'Codex' : 'Claude' },
      signal,
      (driver === 'codex-app' ? 'Codex' : 'Claude') + ' · ' + profileLabelFor(agent)
    );
    const valid = await current();
    const outcome = !valid
      ? 'cancelled'
      : !reply.allow
        ? reply.why === NOT_ALLOWED
          ? 'declined'
          : 'expired'
        : 'enabled';
    if (valid && reply.allow) {
      expected = {
        driver,
        profile: agent.profileDir ?? '',
        connectors: true,
        keychain: setting === 'keychain'
      };
      if (setting === 'keychain') {
        if (!(await changeKeychain(expected))) return 'changed';
      } else await mem.setSetting(previewKey(agent), expected);
    }
    if (outcome === 'enabled' || outcome === 'declined') {
      const provider = driver === 'codex-app' ? 'Codex' : 'Claude';
      const choice = {
        connectors: 'connected tools for ' + provider,
        keychain: 'login Keychain access for Codex'
      }[setting];
      decision?.(`You ${outcome === 'enabled' ? 'enabled' : 'declined'} ${choice}.`);
    }
    record('chat.setup', { driver, setting, outcome });
    if (!valid) return 'changed';
    if (!reply.allow) return 'declined';
  }
  return 'changed';
}

// Change this switch without replacing concurrent approvals or restoring a revoked grant.
export async function changeKeychain(preview: Preview) {
  const result = await (
    await memory()
  ).db.query(
    `update settings set value=value || $2::jsonb where key=$1 and value @> $3::jsonb returning key`,
    [
      previewKey({
        cli: preview.driver === 'codex-app' ? 'codex' : 'claude',
        profileDir: preview.profile
      }),
      JSON.stringify({ keychain: !!preview.keychain }),
      JSON.stringify({ driver: preview.driver, profile: preview.profile, connectors: true })
    ]
  );
  return !!result.rows.length;
}

type Origin = { server: string; connectorId: string; account: string };

// Match the actual server passed to the driver. A name alone cannot identify a connection.
function connectionFor(
  agent: AgentChoice,
  servers: Record<string, unknown>,
  service: string,
  active: () => Promise<boolean>,
  origin?: Origin
): ConnectionPermission | undefined {
  const driver = availableDriver(agent);
  if (!driver) return;
  const server = origin?.server ?? service;
  const hosted = server === 'codex_apps';
  let endpoint = '',
    host = '';
  if (hosted) {
    if (
      driver !== 'codex-app' ||
      !origin ||
      !/^[a-zA-Z0-9_-]{1,160}$/.test(origin.connectorId) ||
      service === server ||
      !/^[a-zA-Z0-9][a-zA-Z0-9 ._-]{0,79}$/.test(service)
    )
      return;
    host = 'Codex app';
  } else {
    if (!Object.hasOwn(servers, server) || server !== service) return;
    const definition = servers[server] as { url?: string };
    if (!definition?.url) return;
    endpoint = definition.url;
    host = new URL(endpoint).hostname;
  }
  const name = serviceName(service);
  const label = name.charAt(0).toUpperCase() + name.slice(1);
  const profile = agent.profileDir ?? '';
  const id = createHash('sha256')
    .update(
      JSON.stringify([
        driver,
        profile,
        server,
        endpoint,
        origin?.connectorId ?? '',
        origin?.account ?? ''
      ])
    )
    .digest('hex');
  return {
    id,
    display: { label, host, provider: driver === 'codex-app' ? 'Codex' : 'Claude' },
    async allowed() {
      const preview = await chatPreview(agent);
      if (!preview?.connectors || !preview.grants?.[id]) return false;
      record('chat.connection', { driver, outcome: 'used' });
      return true;
    },
    async save(current) {
      const mem = await memory();
      if (!(await active()) || !current()) return false;
      const saved = await mem.db
        .transaction(async (tx) => {
          if (!current()) return false;
          const result = await tx.query(
            `update settings set value=jsonb_set(value,'{grants}',coalesce(value->'grants','{}'::jsonb) || $2::jsonb)
          where key=$1 and value @> $3::jsonb returning key`,
            [
              previewKey(agent),
              JSON.stringify({ [id]: { label, host } }),
              JSON.stringify({ driver, profile, connectors: true })
            ]
          );
          if (!current()) throw new Error('Permission expired');
          return !!result.rows.length;
        })
        .catch(() => false);
      if (saved) record('chat.connection', { driver, outcome: 'saved' });
      return saved;
    }
  };
}

export type ToolApproval = (
  service: string,
  tool: string,
  input: Record<string, unknown>,
  signal?: AbortSignal,
  origin?: Origin,
  requestId?: string,
  lookup?: import('./connector-writes.ts').Lookup,
  onBlock?: (message: string) => void,
  source?: 'profile-program' | 'dynamic'
) => Promise<boolean>;

export async function connectedTurn(call: PermitCall, agent: AgentChoice, cancelled?: AbortSignal) {
  return (
    (await chatPreview(agent))?.connectors === true &&
    (await currentChatProfile(call, agent, cancelled))
  );
}

export async function currentChatProfile(
  call: PermitCall,
  agent: AgentChoice,
  cancelled?: AbortSignal
) {
  const access = chatAccess(await (await memory()).getSetting<AccessChoice>('access'));
  return (
    !!access &&
    !access.privateMode &&
    access.agent?.cli === agent.cli &&
    access.agent.profileDir === agent.profileDir &&
    (await fullTextAllowed(access, agent)) &&
    !cancelled?.aborted &&
    !!call.chat &&
    sessionAllowsTools(call.chat, call.sessionId) &&
    !call.closed
  );
}

export function reviewTool(
  call: PermitCall,
  agent: AgentChoice,
  stop?: AbortSignal,
  servers: Record<string, unknown> = {},
  uploads?: Pick<import('./linear-upload.ts').LinearUploads, 'server' | 'assets' | 'attempted'>,
  plan = false,
  auto?: Pick<Preview, 'autoTools' | 'localPrograms'>
): ToolApproval {
  return async (service, tool, input, signal, origin, requestId, lookup, onBlock, source) => {
    const cancelled = signal && stop ? AbortSignal.any([signal, stop]) : (signal ?? stop);
    let automatic = false;
    const program =
      source === 'profile-program' &&
      !origin &&
      agent.cli === 'claude' &&
      Object.hasOwn(auto?.localPrograms ?? {}, service)
        ? auto?.localPrograms?.[service]
        : undefined;
    const active = async () => {
      if (!(await connectedTurn(call, agent, cancelled))) return false;
      if (!automatic) return true;
      const fresh = await chatPreview(agent);
      return fresh?.autoTools === true && (!program || fresh.localPrograms?.[service] === program);
    };
    if (!(await active())) return false;
    // A connector name alone cannot attest that an operation is read-only.
    if (
      plan &&
      ((servers[service] as { url?: string } | undefined)?.url !== 'https://mcp.linear.app/mcp' ||
        (origin && origin.server !== service) ||
        !/^(?:get_(?:issue|project|team|user|document|milestone|issue_status)|list_(?:issues|projects|teams|users|comments|milestones|documents|cycles|issue_statuses|issue_labels)|search_documentation)$/.test(
          tool
        ))
    ) {
      const message =
        'Plan mode blocked this connected tool. Switch out of Plan mode to make changes.';
      call.decision?.(message);
      onBlock?.(message + ' Do not request more permissions or retry in Plan mode.');
      return false;
    }
    const serialized = JSON.stringify(input);
    let check = serialized;
    // A Linear asset path contains three random IDs. Only recognize URLs returned by
    // this turn's successful uploads, in a comment on the approved issue.
    if (uploads && service === uploads.server && tool === 'prepare_file_upload') return false;
    const direct = agent.cli === 'claude' && !origin;
    if (uploads && (uploads.attempted || uploads.assets.size)) {
      const args = (direct ? input : input.arguments) as Record<string, unknown> | undefined;
      let body = args?.body;
      for (const [url, issue] of uploads.assets) {
        if (!serialized.includes(url)) continue;
        if (
          service !== uploads.server ||
          (!direct && origin?.server !== service) ||
          tool !== 'save_comment' ||
          args?.issueId !== issue ||
          Object.keys(args).some((key) => key !== 'body' && key !== 'issueId') ||
          typeof body !== 'string' ||
          !body.includes(url)
        )
          return false;
        body = body.replaceAll(url, 'Linear attachment');
      }
      if (body !== args?.body) {
        const cleaned = { ...args, body };
        check = JSON.stringify(direct ? cleaned : { ...input, arguments: cleaned });
      } else if (uploads.attempted && service === uploads.server && tool === 'save_comment') {
        // Never silently replace a pending, declined or failed transfer with just the caption.
        return false;
      }
    }
    if (serialized.length > 100_000 || (await (await openMatcher()).judge([{ text: check }]))[0])
      return false;
    const connection = connectionFor(agent, servers, service, active, origin);
    // Trust comes from the verified transport, never a provider-supplied tool prefix.
    // A saved Auto choice replaces only the card. All checks and receipts still run.
    automatic =
      !plan &&
      !call.developer &&
      !!call.once &&
      !!call.writes &&
      auto?.autoTools === true &&
      (!!program || (!!connection && (agent.cli === 'codex' ? !!origin : source === 'dynamic')));
    if (automatic && !(await active())) return false;
    const answer = await decide(
      call,
      'mcp__' + service + '__' + tool,
      input,
      cancelled,
      connection,
      automatic
    );
    if (answer.behavior !== 'allow' || !(await active())) return false;
    if (!call.writes) return true;
    const args = origin ? input.arguments : input;
    if (!requestId || !args || typeof args !== 'object' || Array.isArray(args)) return false;
    const endpoint =
      !origin || origin.server === service
        ? (servers[service] as { url?: string } | undefined)?.url
        : undefined;
    const identity =
      connection?.id ??
      JSON.stringify([agent.cli, agent.profileDir, service, origin?.connectorId, origin?.account]);
    if (
      !(await call.writes.begin(
        requestId,
        identity,
        tool,
        args as Record<string, unknown>,
        endpoint === 'https://mcp.linear.app/mcp',
        lookup,
        endpoint === 'https://mcp.slack.com/mcp',
        origin?.server === 'codex_apps',
        async () =>
          (await active()) &&
          !!(await askLocal(
            call,
            {
              title: 'Send another message?',
              detail:
                'This request already sent a message. Review the different message below before sending again.'
            },
            { Service: service, Tool: tool, Arguments: JSON.stringify(args, null, 2) },
            cancelled ?? new AbortController().signal
          ))
      ))
    ) {
      onBlock?.(
        'Uuli stopped this write during duplicate checking. Permission was already granted. Do not repeat the write or ask for permission again. Verify the outcome before reporting success.'
      );
      return false;
    }
    try {
      if (await active()) return true;
    } catch {
      // The final access check failed before dispatch.
    }
    await call.writes.cancel(requestId);
    return false;
  };
}

export interface DriverHost {
  /** Allow bounded provider cleanup before terminating a stopped process. */
  onStop?: (cleanup: () => Promise<void>) => void;
  /** Transfer a completed, idle child to the chat. Its owner must close it on every exit. */
  detach?: () => () => void;
  /** Check the active Codex client before building a thread or sending its instructions. */
  checkCodexSignIn?: boolean;
  prepareClaudeAccountOnly?: boolean;
  windowsLoginCurrent?: () => boolean;
  verifyClaude?: (email: string | undefined, signal: AbortSignal) => Promise<boolean>;
  start: (args?: string[]) => import('node:child_process').ChildProcessWithoutNullStreams;
  emit: (event: Record<string, unknown>) => void;
  signal: AbortSignal;
  executable: string;
  env: NodeJS.ProcessEnv;
}
export type ChatDriver = (host: DriverHost) => Promise<boolean>;
