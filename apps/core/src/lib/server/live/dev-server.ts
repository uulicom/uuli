import { previewIssuer } from '../preview-login.ts';
import { desktopPreviewOwned, desktopBoxAvailable } from './desktop-box.ts';
import {
  type PreviewPortClaim,
  reservePreviewPort,
  claimPreviewPort,
  portReserved,
  releasePreviewPort
} from './preview-ports.ts';
import {
  autoWorktree,
  workerPublishCommand,
  workerMode,
  workerPreviewSignal
} from './worker-grants.ts';
import { recipeFor, previewTree } from './preview-delivery.ts';
import { workers, type Worker } from '../workflows/active.ts';
import { request as httpRequest } from 'node:http';
import { captureSize, credentialOutput } from '../credential-output.ts';
import { onSessionChange } from './session-events.ts';
import { logPassage, plainOutput, previewLog, withLogs } from './preview-log.ts';
import { followsLocal } from './preview-access.ts';
import { appLaunch, appCommand, previewCommand } from './preview-intent.ts';
import { saveDefaults } from '../folder-defaults.ts';
import { previewAdvice, type Issue } from './preview-issues.ts';
import type { PreviewNotice, PreviewRequest } from '../../chats/resources.ts';
import {
  missingPreviewFiles,
  checkPreviewFiles,
  linkPreviewFiles,
  PreviewFileError,
  projectPreviewFiles
} from './preview-files.ts';
import { privateAccess, allowSession, allowAlways, forgetSession } from './preview-access.ts';
import { runTrustedPreview } from './trusted-preview.ts';

import { join } from 'node:path';
import { record } from '../diagnostics.ts';
import {
  developmentFor,
  viteScript,
  needsSetup,
  currentBindings,
  serverVariables,
  needsReview,
  type Environment
} from './development.ts';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { run } from '@uuli/platform';
import { memory } from '@uuli/memory';
import type { AccessChoice } from '@uuli/contract';
import {
  projectPreview,
  previewRevision,
  previewClean,
  previewSession,
  previewRemaining,
  resultOnly,
  workerPreview
} from './preview-session.ts';
import { approvePreview, previewAllowed } from './preview-approval.ts';
import { runBoxed } from './box.ts';
import { said, actionResult, type LiveRead } from './lines.ts';
import type { LiveTurn } from './turn.ts';
import { previousPreviews, rememberPreview, type Session } from './session.ts';

import {
  localPreviewUrl,
  readinessProblem,
  type Launch,
  type PreviewService
} from '../../chats/development.ts';
// Host-side provenance only. Never trust a run ID or a URL in a tool argument.
type PreviewOrigin = { branch: string; run?: string; at: number };
type Spec = Pick<PreviewService, 'readinessPath' | 'acceptedStatuses' | 'launchUrl'> & {
  origin?: PreviewOrigin;
  command: string;
  port: number;
  configuration?: string;
  service?: string;
  target?: number;
  browser?: Launch['browser'];
  dynamic?: boolean;
};
type Server = Spec & {
  issuer?: ReturnType<typeof previewIssuer>;
  pendingProof?: import('./preview-delivery.ts').PreviewProof;
  published?: boolean;
  workerPreview: boolean;
  folder: string;
  group?: number;
  launchId?: string;
  nextProbe?: number;
  session: string;
  chat: string;
  token: string;
  ready: boolean;
  httpStatus?: number;
  controller: AbortController;
  done: Promise<void>;
  exit?: string;
  evidence: ReturnType<typeof previewLog>;
  trusted: boolean;
  online: boolean;
  inspect: { review: boolean; overlap: number; mask: ReturnType<typeof credentialOutput>['mask'] };
  failure?: Issue;
};
type Input = Partial<Pick<Spec, 'port' | 'command' | 'configuration'>> & {
  deliverPath?: string;
  action: 'start' | 'restart' | 'status' | 'stop' | 'logs' | 'lease';
};
type LaunchJob = {
  origin: PreviewOrigin;
  chat: string;
  folder: string;
  commands: string[];
  ports: number[];
  name?: string;
  cancel: AbortController;
  waiting: boolean;
};
const state = globalThis as typeof globalThis & {
  uuliPreviewNotices?: Map<string, PreviewNotice>;
  uuliLoadedPreviews?: boolean;
  uuliLogs?: Map<string, LogEntry>;
  uuliServers?: Map<number, Server>;
  uuliPreviewRequests?: Map<string, PreviewRequest>;
  uuliDiscovering?: Set<Server>;
  uuliPreviewOutcomes?: Map<string, PreviewOutcome>;
  uuliLaunchJobs?: Map<string, LaunchJob>;
};
type LogEntry = {
  chat: string;
  session: string;
  token: string;
  configuration?: string;
  service?: string;
  port: number;
  snapshot: ReturnType<typeof previewLog>['snapshot'];
  command?: string;
  stop?: () => void;
  exit?: string;
};
const logs = (state.uuliLogs ??= new Map<string, LogEntry>());
function track(entry: LogEntry) {
  for (const [key, prior] of logs)
    if (
      !prior.stop &&
      prior.session === entry.session &&
      prior.configuration === entry.configuration &&
      prior.service === entry.service &&
      (!!entry.configuration || prior.port === entry.port)
    )
      logs.delete(key);
  logs.set(entry.token, entry);
  return (exit?: string) => {
    if (logs.get(entry.token) !== entry) return;
    if (!exit) {
      logs.delete(entry.token);
      return;
    }
    const output = entry.snapshot();
    logs.set(entry.token, { ...entry, snapshot: () => output, stop: undefined, exit });
    const closed = [...logs.values()].filter((row) => !row.stop);
    for (const old of closed.slice(0, -32)) logs.delete(old.token);
  };
}
export function previewActivity() {
  const visible = new Set(previewRows().map((row) => row.launchId ?? row.token));
  return [...logs.values()]
    .filter((row) => !visible.has(row.token))
    .map(({ chat, session, token, configuration, service, exit, port }) => ({
      port,
      chat,
      session,
      token,
      configuration,
      service,
      exit
    }));
}
export function previewOutput(
  chat: string,
  session: string,
  token: string,
  action?: 'stop' | 'dismiss' | 'tail',
  revision?: number
) {
  const row = logs.get(token);
  if (!row || row.chat !== chat || row.session !== session) return;
  if (action === 'stop') row.stop?.();
  if (action === 'dismiss' && !row.stop) logs.delete(token);
  if (action === 'stop' || action === 'dismiss') return { ok: true };
  const output = row.snapshot();
  if (action === 'tail')
    return {
      text: plainOutput(output.text)
        .split('\n')
        .filter((line) => line.trim())
        .slice(-25)
        .join('\n')
        .slice(-8192)
    };
  if (output.revision === revision) return { unchanged: true, exit: row.exit };
  return { ...output, exit: row.exit };
}

// Relaunch only the exact service shown in this session, through the ordinary approval path.
export async function restartFromLogs(turn: LiveTurn, token: string) {
  const row = logs.get(token);
  if (
    !row ||
    !turn.write ||
    row.chat !== turn.chat ||
    row.session !== turn.write.session?.id ||
    !(await previewAllowed(turn))
  )
    return said('This preview changed. Check its status.');
  if (logs.get(token) !== row) return said('This preview was replaced.');
  if (row.configuration) {
    turn.write.previewIntent = { server: 'restart', configuration: row.configuration };
    return manageServer(turn, { action: 'restart', configuration: row.configuration });
  }
  if (!row.command || !row.port) return said('Start this service from chat.');
  if (row.stop && servers.get(row.port)?.token === token)
    return manageServer(turn, { action: 'restart', port: row.port });
  return manageServer(turn, { action: 'start', command: row.command, port: row.port });
}
const notices = (state.uuliPreviewNotices ??= new Map<string, PreviewNotice>());
const noticeKey = (id: string, name: string) => JSON.stringify([id, name.toLowerCase()]);
function notifyPreview(
  session: Session,
  env: Environment,
  reason: PreviewNotice['reason'],
  missing: ReturnType<typeof missingPreviewFiles> = []
) {
  const configuration = env.launch.name;
  const key = noticeKey(session.id, configuration);
  const omit = [...new Set(missing.map((m) => m.file))];
  const message =
    reason === 'missing_folder'
      ? [
          ...new Set(
            missing.map(
              (m) => m.service + ' can’t start because ' + m.folder + '/ is missing on this branch.'
            )
          )
        ].join(' ')
      : (reason === 'revision_changed'
          ? 'The worktree revision changed.'
          : 'Folder Settings changed.') +
        ' Restart ' +
        configuration +
        ' to use the new ' +
        (reason === 'revision_changed' ? 'revision.' : 'settings.');
  const prior = notices.get(key);
  if (
    prior?.folder === env.ctx.path[0].id &&
    prior.message === message &&
    JSON.stringify(prior.omit ?? []) === JSON.stringify(omit)
  )
    return prior;
  const notice = {
    chat: session.chat,
    session: session.id,
    configuration,
    folder: env.ctx.path[0].id,
    token: randomUUID(),
    reason,
    message,
    ...(omit.length ? { omit } : {})
  };
  notices.delete(key);
  notices.set(key, notice);
  if (notices.size > 128) notices.delete(notices.keys().next().value!);
  return notice;
}

export function previewNotices() {
  if (!state.uuliLoadedPreviews) {
    state.uuliLoadedPreviews = true;
    for (const item of previousPreviews()) {
      const key = noticeKey(item.session, item.configuration);
      if (
        !notices.has(key) &&
        !processes(item.session).some((s) => s.configuration === item.configuration)
      )
        notices.set(key, {
          ...item,
          reason: 'restore',
          token: randomUUID(),
          message: item.configuration + ' was running before Uuli closed.'
        });
    }
  }
  return [...notices.values()];
}

function describeNotice(n: PreviewNotice) {
  return (
    n.message +
    (n.omit
      ? ' Use the chat controls to start without ' +
        n.omit.join(', ') +
        ' for this launch or open Folder Settings. Do not copy files or retry.'
      : '')
  );
}

export function dismissPreview(chat: string, session: string, token: string) {
  const notice = previewNotices().find(
    (n) => n.token === token && n.chat === chat && n.session === session
  );
  if (notice?.reason === 'restore') rememberPreview(session, notice.configuration);
  return !!notice && notices.delete(noticeKey(session, notice.configuration));
}

// Only the work route may retry a displayed notice. Never accept paths or commands from the client.
export async function retryPreview(turn: LiveTurn, token: string) {
  const notice = previewNotices().find(
    (n) => n.token === token && n.chat === turn.chat && n.session === turn.write?.session?.id
  );
  if (!notice) return said('This preview changed. Check its status.');
  if (!turn.write || !(await previewAllowed(turn)))
    return said('Check the session and command permission.');
  const configuration = notice.configuration;
  // The button requests this saved configuration only. Apply the normal launch review.
  turn.write.previewIntent = { server: 'restart', configuration };
  return manageServer(turn, { action: 'restart', configuration }, notice);
}

const servers = (state.uuliServers ??= new Map<number, Server>());
// A launch can be active before it has a visible endpoint, including across a Dev reload.
const discovering = (state.uuliDiscovering ??= new Set<Server>());
const jobs = (state.uuliLaunchJobs ??= new Map<string, LaunchJob>());
// Keep only host-written summaries. Never retain the command, path, logs or approval fields.
type PreviewOutcome = { ports: number[]; detail: string; at: number };
const outcomes = (state.uuliPreviewOutcomes ??= new Map<string, PreviewOutcome>());
function rememberOutcome(id: string, ports: number[], detail: string) {
  outcomes.delete(id);
  outcomes.set(id, { ports: ports.slice(0, 32), detail, at: Date.now() });
  if (outcomes.size > 64) outcomes.delete(outcomes.keys().next().value!);
}
function lastOutcome(id: string, port?: number) {
  const item = outcomes.get(id);
  if (!item || Date.now() - item.at > 600000 || (port && !item.ports.includes(port))) return '';
  return 'Last preview: ' + item.detail;
}
function exitReason(s: Server) {
  if (!s.controller.signal.aborted) return 'The server process exited.';
  if (s.failure === 'listener' || s.exit?.startsWith('Could not verify'))
    return 'Listener verification failed.';
  return 'Preview access ended or the session changed.';
}
export const previewActive = (chat: string) =>
  [...jobs.values()].some((job) => job.chat === chat && !job.cancel.signal.aborted) ||
  [...servers.values(), ...discovering].some((s) => s.chat === chat && active(s));
export const previewCount = () =>
  jobs.size + [...servers.values(), ...discovering].filter(active).length;
export const previewsRunning = () =>
  jobs.size > 0 || [...servers.values(), ...discovering].some(active);
function pendingStatus(job: NonNullable<ReturnType<typeof jobs.get>>) {
  const where = job.ports.length ? ' on port ' + job.ports.join(', ') : '';
  return (
    (job.waiting ? 'Waiting for your approval to start the server' : 'Preparing the preview') +
    where +
    '. Check status before retrying.'
  );
}
const address = (port: number) => 'http://127.0.0.1:' + port + '/';

// Task runners can give each foreground task its own group. Include only
// live group leaders descended from the process Uuli started. Read IDs only.
export function previewGroups(root: number, snapshot: string) {
  const children = new Map<number, number[]>();
  const leaders = new Set<number>();
  for (const line of snapshot.split('\n')) {
    const [pid, parent, group] = line.trim().split(/\s+/).map(Number);
    if (!(pid > 1 && parent >= 0 && group > 1)) continue;
    if (pid === group) leaders.add(pid);
    const list = children.get(parent) ?? [];
    list.push(pid);
    children.set(parent, list);
  }
  const groups = new Set<number>();
  if (!leaders.has(root)) return groups;
  const tree = new Set([root]);
  for (const pid of tree) {
    if (leaders.has(pid)) groups.add(pid);
    for (const child of children.get(pid) ?? []) tree.add(child);
  }
  return groups;
}
async function currentGroups(root: number) {
  const r = await run('/bin/ps', ['-axo', 'pid=,ppid=,pgid='], { timeoutMs: 2500 });
  return r.ok ? previewGroups(root, r.stdout) : new Set<number>();
}
type Owners = number | ReadonlySet<number>;
const ownsGroup = (owners: Owners, group: number) =>
  group > 0 && (typeof owners === 'number' ? owners === group : owners.has(group));

export function ownsListener(output: string, group: Owners, port: number, trusted = false) {
  let owner = 0,
    found = false;
  for (const line of output.split('\n')) {
    if (line.startsWith('p')) owner = 0;
    if (line.startsWith('g')) owner = Number(line.slice(1));
    if (line.startsWith('n')) {
      if (
        !ownsGroup(group, owner) ||
        (line !== 'n127.0.0.1:' + port &&
          !(trusted && (line === 'n*:' + port || line === 'n[::1]:' + port)))
      )
        return false;
      found = true;
    }
  }
  return found;
}
async function listeners(port: number) {
  return run('/usr/sbin/lsof', ['-nP', '-iTCP:' + port, '-sTCP:LISTEN', '-F', 'pgn'], {
    timeoutMs: 2500
  });
}
// Check only child PIDs tracked by this process. Never signal a PID on wake.
export function reconcilePreviews() {
  for (const s of launches()) {
    if (!s.group || !active(s)) continue;
    try {
      process.kill(s.group, 0);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ESRCH') s.ready = false;
    }
  }
}
function active(s: Server) {
  return !s.exit && !s.controller.signal.aborted;
}
// Only the latest action for each verified launch matters. Keep closes through a
// subsequent stop so a close + stop sequence can finish between UI polls.
const requests = (state.uuliPreviewRequests ??= new Map<string, PreviewRequest>());
export function previewRequests() {
  for (const [token, r] of requests) {
    if (
      r.expires <= Date.now() ||
      (r.action === 'open' && previewToken(r.session, r.port) !== token)
    )
      requests.delete(token);
  }
  return [...requests.values()];
}
export function requestPreviewView(
  action: PreviewRequest['action'],
  chat: string,
  session: string,
  port: number,
  token: string,
  id: string = randomUUID()
) {
  const server = servers.get(port);
  if (
    !server ||
    server.chat !== chat ||
    server.session !== session ||
    server.token !== token ||
    !active(server) ||
    (action === 'open' && !server.ready) ||
    server.workerPreview
  )
    return false;
  previewRequests();
  requests.delete(token);
  requests.set(token, {
    action,
    chat,
    session,
    port,
    token,
    id,
    expires: Date.now() + 30000
  });
  return true;
}
export function previewRows() {
  return [...servers.values()]
    .filter((s) => active(s) && (!s.dynamic || !!s.httpStatus))
    .map(
      ({
        launchId,
        chat,
        session,
        port,
        token,
        ready,
        httpStatus,
        readinessPath,
        launchUrl,
        configuration,
        service,
        dynamic,
        trusted,
        browser,
        target
      }) => ({
        configuration,
        service,
        dynamic,
        trusted,
        browser,
        target,
        primary: target === port,
        launchId,
        chat,
        session,
        port,
        token,
        ready,
        readinessPath,
        launchUrl,
        httpStatus
      })
    );
}
// Include reservations awaiting approval, before a process or port even exists.
// A configured target takes precedence. Never select a random sibling service.
export function resultLaunch(session: Session, belongs?: (origin: PreviewOrigin) => boolean) {
  const matches = (s: { chat: string; folder: string; origin?: PreviewOrigin }) =>
    s.chat === session.chat &&
    s.folder === session.folder &&
    (!s.origin || s.origin.branch === (session.worktree?.branch ?? '')) &&
    (!belongs || (!!s.origin && belongs(s.origin)));
  const job = jobs.get(session.id);
  const starting = !!job && !job.cancel.signal.aborted && matches(job);
  const rows = previewRows().filter((row) => {
    const s = servers.get(row.port);
    return row.session === session.id && s && matches(s);
  });
  const targets = rows.some((r) => r.target);
  const ready = rows.filter((r) => r.ready && (!targets || r.primary));
  const row = ready.length === 1 ? ready[0] : undefined;
  if (row || starting) return { row, starting };
}

// The rendering path must still have the exact launch that supplied the
// address. A listener owning the same port after a restart is not sufficient.
export async function resultUrl(row: ReturnType<typeof previewRows>[number], verify: boolean) {
  const { session, port, token } = row;
  const url = row.ready && localPreviewUrl(port, row.launchUrl);
  if (
    !url ||
    previewToken(session, port) !== token ||
    (verify && (await readyUrl(session, port)) !== url)
  )
    return;
  if (previewToken(session, port) === token) return url;
}

export function workerPreviewPort(id: string, port: number, token: string) {
  const server = servers.get(port);
  return (
    !!server?.workerPreview && server.session === id && server.token === token && active(server)
  );
}
export function confirmProtectedPage(chat: string, port: number, token: string, path: string) {
  const s = servers.get(port);
  const worker = workers.get(chat);
  if (
    !s ||
    !worker ||
    !s.issuer ||
    !active(s) ||
    s.chat !== chat ||
    s.token !== token ||
    s.pendingProof?.path !== path ||
    worker.turnSession !== s.session ||
    worker.controller?.signal.aborted
  )
    return;
  worker.previewProof = s.pendingProof;
  delete s.pendingProof;
}
export function previewLoginHeader(url: string, token: string) {
  const s = servers.get(Number(new URL(url).port));
  if (s && s.token === token && active(s) && s.ready) return s.issuer?.issue('GET', url);
}
export function previewInspectInfo(id: string, port: number) {
  const s = servers.get(port);
  if (s && active(s) && s.session === id)
    return { ...s.inspect, token: s.token, signal: s.controller.signal };
}
export function previewToken(id: string, port: number) {
  const s = servers.get(port);
  return s && active(s) && s.session === id ? s.token : undefined;
}
export async function readyUrl(id: string, port: number) {
  const s = servers.get(port);
  if (s?.session !== id) return;
  if (!s?.group || s.controller.signal.aborted || s.exit) return;
  const owned = async () => {
    if (process.platform !== 'darwin') return !!s.group && desktopPreviewOwned(s.group, s.port);
    const result = await listeners(s.port);
    if (!result.ok) return false;
    return (
      ownsListener(result.stdout, s.group!, s.port, s.trusted) ||
      (!!result.stdout &&
        ownsListener(result.stdout, await currentGroups(s.group!), s.port, s.trusted))
    );
  };
  const reset = () => {
    s.ready = false;
    s.httpStatus = undefined;
  };
  if (!(await owned())) return reset();
  const url = localPreviewUrl(s.port, s.readinessPath);
  const launch = localPreviewUrl(s.port, s.launchUrl);
  if (!url || !launch) return reset();
  // No proxy, response body or redirects. Check ownership again after probing.
  const response =
    process.platform !== 'darwin' || s.issuer
      ? await new Promise<{ ok: boolean; stdout: string }>((resolve) => {
          const probe = httpRequest(
            url,
            {
              method: 'HEAD',
              headers: s.issuer ? { 'x-uuli-preview': s.issuer.issue('HEAD', url)! } : undefined,
              agent: false,
              signal: AbortSignal.timeout(2000)
            },
            (response) => {
              response.destroy();
              resolve({ ok: true, stdout: String(response.statusCode) });
            }
          );
          probe.on('error', () => resolve({ ok: false, stdout: '' }));
          probe.end();
        })
      : await run(
          '/usr/bin/curl',
          [
            '-q',
            '--noproxy',
            '*',
            '-s',
            '--max-time',
            '2',
            '--head',
            '--output',
            '/dev/null',
            '--write-out',
            '%{http_code}',
            url
          ],
          { timeoutMs: 3000 }
        );
  if (
    response.ok &&
    /^[2-5]\d\d$/.test(response.stdout.trim()) &&
    (await owned()) &&
    servers.get(port) === s &&
    !s.exit &&
    !s.controller.signal.aborted
  ) {
    // An API can be serving requests even if it has no landing page at /.
    s.httpStatus = Number(response.stdout.trim());
    s.ready = s.issuer
      ? s.httpStatus === 204
      : (s.acceptedStatuses?.includes(s.httpStatus) ?? s.httpStatus < 300);
    if (s.ready) return launch;
  } else reset();
}

// Bind stops to one launch, never to a port that can be reused.
export function restartPreviews() {
  return [
    ...Array.from(jobs.values(), (job) => ({
      chat: job.chat,
      instance: job.cancel,
      label: job.name,
      stop: job.cancel.signal.aborted
        ? undefined
        : () => {
            job.cancel.abort();
            return true;
          }
    })),
    ...launches()
      .filter(active)
      .map((s) => ({
        chat: s.chat,
        instance: s.controller,
        label: s.service ?? s.configuration,
        stop: async () => {
          await endLaunch(s);
          return true;
        }
      }))
  ];
}
async function endLaunch(s: Server) {
  s.controller.abort('stop');
  await s.done;
  removeEndpoints(s);
}

export function runHasPreview(run: string) {
  return (
    [...jobs.values()].some((j) => j.origin.run === run && !j.cancel.signal.aborted) ||
    launches().some((s) => s.origin?.run === run && active(s))
  );
}

// Abort immediately. Process groups and listener receipts settle asynchronously.
export function stopRunPreviews(run: string) {
  for (const [id, job] of jobs)
    if (job.origin.run === run) {
      job.cancel.abort();
      releasePreviewPort(id);
    }
  for (const s of launches()) if (s.origin?.run === run && active(s)) void endLaunch(s);
}

export async function stopPreview(id: string, port?: number, configuration?: string) {
  if (!port && !configuration) {
    releasePreviewPort(id);
    forgetSession(id);
    for (const [token, log] of logs) if (log.session === id) logs.delete(token);
    for (const [key, n] of notices) if (n.session === id) notices.delete(key);
  }
  if (!configuration && lastOutcome(id, port)) outcomes.delete(id);
  const job = jobs.get(id);
  if (job && (!configuration || configuration === job.name) && (!port || job.ports.includes(port)))
    job.cancel.abort();
  await stopRunning(id, port, configuration);
}
function launches() {
  return [...servers.values(), ...discovering].filter((s) => !s.launchId);
}
function processes(id: string) {
  return launches().filter((s) => s.session === id && active(s));
}
async function stopRunning(id: string, port?: number, configuration?: string) {
  const matches = port ? [servers.get(port)] : launches();
  await Promise.all(
    matches.map(async (s) => {
      if (!s || s.session !== id || (configuration && s.configuration !== configuration)) return;
      await endLaunch(s);
    })
  );
}
function removeEndpoints(s: Server) {
  for (const [port, row] of servers) if (row.controller === s.controller) servers.delete(port);
}

// Trusted services may bind all interfaces. Still require group ownership. readyUrl independently
// checks all owners before and after HTTP, including when the browser opens.
export function groupPorts(output: string, group: Owners, trusted = false) {
  const ports = new Set<number>();
  let owner = 0;
  for (const line of output.split('\n')) {
    if (line.startsWith('p')) owner = 0;
    if (line.startsWith('g')) owner = Number(line.slice(1));
    const match = (trusted ? /^n\*:(\d+)$/.exec(line) : null) ?? /^n127\.0\.0\.1:(\d+)$/.exec(line);
    if (ownsGroup(group, owner) && match && +match[1] >= 1024 && +match[1] <= 65535)
      ports.add(+match[1]);
  }
  return ports;
}

// A stale simulator mount can warn even when the new process has no listeners yet.
export function retryListenerProbe(code: number | null, stdout: string, stderr: string) {
  return (
    code === 1 &&
    !stdout &&
    /^lsof: WARNING: can't stat\(\) apfs file system \/Library\/Developer\/CoreSimulator\/Volumes\/[\w.-]+\n +Output information may be incomplete\.\n +assuming "dev=[\da-fA-F]+" from mount table\n?$/.test(
      stderr
    )
  );
}

async function discoverEndpoints(s: Server, online: boolean, retries = 0): Promise<void> {
  if (!s.group || !active(s)) return;
  const groups = await currentGroups(s.group);
  if (!active(s)) return;
  if (!groups.size) {
    if (online) {
      s.exit = 'Could not verify the running services. Check local process access.';
      s.controller.abort();
    }
    return;
  }
  const result = await run(
    '/usr/sbin/lsof',
    ['-nP', '-a', '-g', [...groups].join(','), '-iTCP', '-sTCP:LISTEN', '-F', 'pgn'],
    { timeoutMs: 2500 }
  );
  if (!active(s)) return;
  if (!result.ok && !(result.code === 1 && !result.stdout && !result.stderr)) {
    if (online && retries > 0 && retryListenerProbe(result.code, result.stdout, result.stderr)) {
      await delay(250);
      if (active(s)) await discoverEndpoints(s, online, retries - 1);
      return;
    }
    if (online) {
      s.exit = 'Could not verify the network listeners. Check local process access.';
      s.controller.abort();
    }
    return;
  }
  // macOS can accept a wildcard bind even with the localhost profile. Check the
  // whole command group, including extra ports behind a single configured port.
  if (
    online &&
    !s.trusted &&
    result.stdout
      .split('\n')
      .some((line) => line.startsWith('n') && !/^n(?:127\.0\.0\.1|\[::1\]):\d+$/.test(line))
  ) {
    s.failure = 'listener';
    s.exit = previewAdvice('listener', online);
    s.controller.abort();
    return;
  }
  if (!s.dynamic) return;
  const ports = groupPorts(result.stdout, groups, s.trusted);
  for (const [port, row] of servers)
    if (row.controller === s.controller && !ports.has(port)) servers.delete(port);
  // Probe a bounded number at a time. Task runners often expose helper sockets
  // before the site. Prioritize the configured target, then stable lower ports.
  const queue = [...ports].sort((a, b) => Number(b === s.target) - Number(a === s.target) || a - b);
  async function inspect(port: number) {
    if (!active(s)) return;
    const existing = servers.get(port);
    if (existing && existing.controller !== s.controller && active(existing)) return;
    if (!existing || !active(existing)) {
      const owned = ownsListener((await listeners(port)).stdout, groups, port, s.trusted);
      if (!active(s) || !owned || servers.get(port) !== existing) return;
      servers.set(port, { ...s, port, launchId: s.token, token: randomUUID() });
    }
    const row = servers.get(port);
    if (!row || row.ready || (row.nextProbe ?? 0) > Date.now()) return;
    await readyUrl(s.session, port);
    row.nextProbe = Date.now() + (s.target === port ? 600 : 5000);
  }
  await Promise.all(
    Array.from({ length: Math.min(4, queue.length) }, async () => {
      while (queue.length && active(s)) await inspect(queue.shift()!);
    })
  );
}

async function authorized(session: Session, developer?: string) {
  const current: Session | null = await previewSession(session);
  const access = await (await memory()).getSetting<AccessChoice>('access');
  return (
    !!access?.liveReads &&
    !!access.liveWrites &&
    !access.privateMode &&
    current?.id === session.id &&
    current.folder === session.folder &&
    (!developer || (!!current.preset?.native && current.preset.native.developer === developer)) &&
    (current.commandsFine || projectPreview(current))
  );
}

// Only a reviewed foreground command can be supervised. Never accept a PID from the model.
export function supervise(
  session: Session,
  spec: Spec,
  valid = () => authorized(session),
  settings?: {
    variables: Record<string, string>;
    workerBindings: boolean;
    trusted?: boolean;
    internet?: boolean;
    files?: string[];
    release?: () => void;
    portClaim?: PreviewPortClaim;
    grant?: AbortSignal;
  }
) {
  if (
    readinessProblem(spec) ||
    servers.has(spec.port) ||
    !Number.isInteger(spec.port) ||
    (spec.port < 1024 && !(spec.port === 0 && spec.dynamic)) ||
    spec.port > 65535
  )
    throw new Error('Unavailable preview');
  const controller = new AbortController();
  const revoke = () => controller.abort();
  if (settings?.grant?.aborted) throw new Error('Preview grant expired');
  settings?.grant?.addEventListener('abort', revoke, { once: true });
  const values = Object.values(settings?.variables ?? {});
  const s: Server = {
    ...spec,
    issuer:
      process.platform === 'darwin' &&
      !settings?.trusted &&
      !settings?.internet &&
      !settings?.files?.length &&
      !values.length &&
      spec.command.trim() === 'npm run dev -w @uuli/core'
        ? previewIssuer(spec.port)
        : undefined,
    folder: session.folder,
    workerPreview: workerPreview(session),
    evidence: previewLog(values, true),
    trusted: settings?.trusted === true,
    inspect: {
      review: !!(
        settings?.trusted ||
        settings?.internet ||
        settings?.files?.length ||
        values.length
      ),
      overlap: captureSize(0, values),
      mask: credentialOutput(values).mask
    },
    online: settings?.internet === true,
    chat: session.chat,
    session: session.id,
    token: randomUUID(),
    ready: false,
    controller,
    done: Promise.resolve()
  };
  function reportExit() {
    const ports = [...servers.values()]
      .filter((row) => row.controller === controller)
      .map((row) => row.port);
    rememberOutcome(s.session, ports, exitReason(s));
  }
  controller.signal.addEventListener(
    'abort',
    () => {
      if (s.published && controller.signal.reason !== 'stop') reportExit();
    },
    { once: true }
  );
  const finish = track({
    chat: s.chat,
    session: s.session,
    port: s.port,
    token: s.token,
    configuration: s.configuration,
    service: s.service,
    snapshot: s.evidence.snapshot,
    command: spec.configuration ? undefined : spec.command,
    stop: () => controller.abort('stop')
  });
  if (spec.dynamic) discovering.add(s);
  else servers.set(s.port, s);
  const fastUntil = Date.now() + 15000;
  let probe: ReturnType<typeof setTimeout> | undefined;
  let firstProbe = true;
  async function refresh() {
    if (!active(s)) return;
    try {
      if (process.platform !== 'darwin') return;
      await discoverEndpoints(
        s,
        settings?.internet === true || !!settings?.grant,
        firstProbe ? 8 : 0
      );
      firstProbe = false;
    } catch {
      controller.abort();
    }
    if (active(s)) {
      probe = setTimeout(refresh, Date.now() < fastUntil ? 500 : 5000);
      probe.unref();
    }
  }
  // Grant updates arrive immediately. Recheck external changes too (Git and file links).
  const checkAccess = () => {
    if (!active(s)) return;
    void valid()
      .then((ok) => {
        if (!ok) controller.abort();
      })
      .catch(() => controller.abort());
  };
  const unsubscribe = onSessionChange(checkAccess);
  const timer = setInterval(checkAccess, 2000);
  timer.unref();
  const run = s.trusted ? runTrustedPreview : runBoxed;
  s.done = run({
    folder: session.folder,
    autoWorktree: !!settings?.grant && s.workerPreview && !!autoWorktree(session),
    argv: ['/bin/bash', '--noprofile', '--norc', '-c', spec.command],
    signal: controller.signal,
    preview: {
      ...settings,
      verifier: s.issuer?.verifier,
      developer: !!(session.preset?.native && session.preset.native.developer),
      workerPreview: s.workerPreview,
      evidence: s.evidence,
      port: s.port,
      remaining: () => previewRemaining(session),
      onGroup: (pid) => (s.group = pid)
    }
  })
    .then((r) => {
      s.exit ??= r.started
        ? 'Server exited' +
          (r.code === null ? '' : ' with code ' + r.code) +
          '.' +
          (r.previewIssue ? ' ' + r.previewIssue : '')
        : 'The server could not start.';
    })
    .catch(() => {
      s.exit = 'The server could not start.';
    })
    .finally(() => {
      if (s.published && !controller.signal.aborted) reportExit();
      settings?.grant?.removeEventListener('abort', revoke);
      settings?.release?.();
      settings?.portClaim?.release();
      if (
        s.configuration &&
        !processes(s.session).some((row) => row !== s && row.configuration === s.configuration)
      )
        rememberPreview(s.session, s.configuration);
      s.evidence.finish();
      finish(
        controller.signal.aborted
          ? s.failure
            ? previewAdvice(s.failure, s.online)
            : 'Stopped'
          : s.exit
      );
      unsubscribe();
      clearInterval(timer);
      if (probe) clearTimeout(probe);
      if (s.dynamic) {
        discovering.delete(s);
        removeEndpoints(s);
        return;
      }
      if (controller.signal.aborted || !previewRemaining(session)) {
        if (servers.get(s.port) === s) servers.delete(s.port);
      } else
        setTimeout(() => {
          if (servers.get(s.port) === s) servers.delete(s.port);
        }, 60_000).unref();
    });
  if (spec.dynamic || settings?.internet || settings?.grant) {
    probe = setTimeout(refresh, 400);
    probe.unref();
  }
  return s;
}

async function sameEnvironment(session: Session, env: Environment) {
  const current = await developmentFor(session, env.launch.name, env.draft);
  if (!current || current.stamp !== env.stamp) return false;
  for (const service of current.launch.services) {
    if (!service.credentials.length) continue;
    if (session.connectors === false || (await previewSession(session))?.connectors === false)
      return false;
    await currentBindings(current, service);
  }
  return true;
}

function hint(port: number) {
  const s = servers.get(port);
  const issue = s?.evidence?.issue();
  return s && issue && (s.httpStatus ?? 0) >= 500 ? ' ' + previewAdvice(issue, s.online) : '';
}
function describe(row: ReturnType<typeof previewRows>[number]) {
  return (
    [row.configuration, row.service, row.port].filter(Boolean).join(' · ') +
    (row.ready
      ? ' (ready)'
      : row.httpStatus
        ? ' (HTTP ' + row.httpStatus + ' at ' + (row.readinessPath ?? '/') + ')'
        : ' (starting)') +
    (row.primary ? ' (browser target)' : '') +
    hint(row.port)
  );
}

type Endpoint = ReturnType<typeof previewRows>[number];
export function previewSettled(
  rows: Pick<Endpoint, 'ready' | 'port' | 'dynamic' | 'httpStatus'>[],
  target: number | undefined
) {
  if (target) return rows.some((r) => r.port === target && r.ready);
  return (
    rows.some((r) => r.ready) ||
    rows.every((r) => !r.dynamic && !!r.httpStatus && r.httpStatus < 500)
  );
}
function describeAll(rows: Endpoint[]) {
  const important = rows.filter(
    (r) => r.ready || r.primary || !r.dynamic || (r.httpStatus ?? 0) >= 500
  );
  const other = rows.length - important.length;
  return [
    important
      .sort((a, b) => Number(b.primary) - Number(a.primary) || a.port - b.port)
      .map(describe)
      .join(', '),
    other
      ? other +
        ' additional ports have no ready page. These can include internal tools. Check status for a specific port.'
      : ''
  ]
    .filter(Boolean)
    .join('. ');
}

function configurations(env?: Environment) {
  if (!env) return '';
  return (
    env.launches
      .map(
        (l, i) =>
          l.name +
          (i ? '' : ' (default)') +
          ' configured ' +
          l.services
            .map(
              (s) =>
                (s.port ? 'on port ' + s.port : 'with automatic ports') +
                ' for ' +
                s.name +
                (l.trusted
                  ? ' (Mac user, outside sandbox)'
                  : s.internet
                    ? ' (internet on)'
                    : ' (offline)')
            )
            .join(', ') +
          (l.target ? ' · open ' + l.target : '')
      )
      .join('; ') + '. Use start with configuration only. '
  );
}

function conflictMessage(port: number, profile?: Environment) {
  const alternatives = profile?.launches
    .filter(
      (l) =>
        l.name !== profile.launch.name &&
        l.target !== port &&
        l.services.every((s) => s.port && s.port !== port)
    )
    .map((l) => l.name);
  const hint = alternatives?.length
    ? ' Configurations that avoid this port: ' + alternatives.join(', ') + '.'
    : '';
  return (
    'Port ' +
    port +
    ' is already in use. The other process was left running. Use another configuration, or change the service port and any dependent URLs together.' +
    hint
  );
}

async function launchFields(
  turn: LiveTurn,
  env: Environment | undefined,
  services: PreviewService[],
  install: string
) {
  const fields: Record<string, string> = {};
  if (env) fields.Configuration = env.launch.name;
  if (install) fields['Install first'] = install;
  const showNetwork = !env?.launch.trusted && services.some((s) => s.internet);
  for (const [index, service] of services.entries()) {
    const prefix = services.length > 1 ? index + 1 + ' · ' + service.name + ' / ' : '';
    fields[prefix + 'Command'] = service.command;
    fields[prefix + 'Address'] = service.port ? address(service.port) : 'Discover local ports';
    if (service.readinessPath || service.acceptedStatuses || service.launchUrl) {
      fields[prefix + 'Readiness'] =
        'HEAD ' +
        (service.readinessPath ?? '/') +
        ' · HTTP ' +
        (service.acceptedStatuses?.join(', ') ?? '2xx');
      fields[prefix + 'Open'] = service.launchUrl ?? '/';
    }
    if (!env) continue;
    if (showNetwork) fields[prefix + 'Internet access'] = service.internet ? 'On' : 'Off';
    if (service.files.length) fields[prefix + 'Environment files'] = service.files.join('\n');
    if (service.credentials.length) {
      if (
        turn.write?.session?.connectors === false ||
        !turn.write?.credentialSignal ||
        turn.write.credentialSignal.aborted
      )
        return;
      fields[prefix + 'Keychain variables'] = (await currentBindings(env, service))
        .map((r) => r.target)
        .join('\n');
    }
  }
  return fields;
}

// A temporary preview belongs to one worker attempt. Changing the command or
// port after Stop must not turn an inspection loop into a queue of approvals.
type PreviewAttempt = {
  last?: string;
  starts: number;
  finished: boolean;
  launches: WeakSet<AbortController>;
};
const previewAttempts = new WeakMap<Worker, PreviewAttempt>();
const retryWorkerStart =
  'One Auto correction is available. Fix the error, then use start with the project dev script and omit port if it reads PORT. Otherwise lease a fresh port for the corrected command. Do not use restart.';
const finishedNote =
  'This step already used its temporary preview. Do not start another or ask for approval again. Finish other checks and report any unverified work to the parent.';

export async function manageServer(turn: LiveTurn, input: Input, retry?: PreviewNotice) {
  const session = turn.write?.session;
  if (!session || (!session.worktree && !projectPreview(session)) || turn.chat !== session.chat)
    return said('Use an isolated work session.');
  const id = session.id;
  if (input.action === 'logs') {
    if (!(await previewAllowed(turn))) return said('Check the session and command permission.');
    const token = input.port
      ? (servers.get(input.port)?.launchId ?? servers.get(input.port)?.token)
      : undefined;
    const matching = [...logs.values()].filter(
      (log) =>
        log.session === id &&
        log.chat === turn.chat &&
        (!input.port || log.token === token || log.port === input.port) &&
        (!input.configuration || log.configuration === input.configuration)
    );
    if (!matching.length) return said('No recent server output in this session.');
    return withLogs(
      actionResult('Recent output from this session.', 'read'),
      matching.map((log) =>
        [log.configuration, log.service, log.exit, logPassage(log.snapshot())]
          .filter(Boolean)
          .join('\n')
      )
    );
  }
  const job = jobs.get(id);
  const intent = turn.write?.previewIntent;
  const starting = input.action === 'start' || input.action === 'restart';
  // A later failure can have the same message after a restart has stopped the old process.
  const precondition = (note: string): LiveRead =>
    starting ? { ...said(note), launchPrecondition: true } : said(note);
  const app = starting ? intent?.app : undefined;
  if (starting && intent?.declined) return said('The request was declined. Do not retry.');
  const draft = intent?.draft;
  let named =
    input.configuration?.trim() ??
    ((input.action === 'start' || input.action === 'restart') && !input.command && !input.port
      ? turn.write?.previewIntent?.configuration
      : undefined);
  if (
    job &&
    input.action !== 'stop' &&
    (!input.port || job.ports.includes(input.port) || input.action !== 'status')
  )
    return actionResult(pendingStatus(job), 'read');
  const worker = workerPreview(session) ? workers.get(session.chat) : undefined;
  const automatic = worker && autoWorktree(session) && workerPreviewSignal(session);
  // A failed or stopped process has no port to reuse. Start its original
  // command on a new lease, bound to this attempt and its remaining budget.
  if (
    automatic &&
    input.action === 'restart' &&
    !named &&
    !processes(id).some((s) => s.workerPreview && active(s))
  ) {
    const command = input.command ?? previewAttempts.get(worker!)?.last;
    if (command) input = { action: 'start', command };
  }
  const restarting = automatic && input.action === 'restart';
  const recipe =
    input.deliverPath === undefined ? undefined : recipeFor(input.command, input.deliverPath);
  const owner = recipe && !resultOnly(session) ? workers.get(session.chat) : undefined;
  if (input.deliverPath !== undefined) {
    if (
      !recipe ||
      input.action !== 'start' ||
      named ||
      input.port ||
      (!resultOnly(session) &&
        (!owner || owner.turnSession !== id || owner.controller?.signal.aborted))
    )
      return precondition(
        'Use start with deliverPath, one local foreground command and no fixed port. Use PORT or {port} and an app path such as /. Leave out credentials and shell chains.'
      );
    if (owner && processes(id).some(active))
      return precondition(
        'Stop the current preview before starting the finished app with deliverPath.'
      );
  }
  if (input.action === 'lease' || (worker && starting) || recipe) {
    if (!(await previewAllowed(turn))) return said('Check the session and command permission.');
    if (intent?.declined) return said('The request was declined. Do not retry.');
    const waiting = jobs.get(id);
    if (waiting) return actionResult(pendingStatus(waiting), 'read');
    if (worker && !restarting && processes(id).some((s) => s.workerPreview)) {
      const rows = previewRows().filter((row) => row.session === id);
      return actionResult(
        'Reuse this step’s managed preview. Inspect again after edits. ' +
          (rows.length ? describeAll(rows) : 'Waiting for a local address.'),
        'read'
      );
    }
    if (automatic && (previewAttempts.get(worker!)?.starts ?? 0) >= 6)
      return said(
        'This turn used all six preview starts. Finish other checks and report the result.'
      );
    if (worker && previewAttempts.get(worker)?.finished) return said(finishedNote);
    if (input.action === 'lease' || (!restarting && input.command && !input.port && !named)) {
      if (input.action === 'lease' && (input.port || input.command || named))
        return said('Use lease alone. It reserves a port without starting a process.');
      if (intent?.port) return said('Use the requested port.');
      const reserved = await reservePreviewPort(
        id,
        turn.signal,
        (p) => servers.has(p) || [...jobs.values()].some((j) => j.ports.includes(p))
      );
      if (!reserved) return precondition('No port reserved. Check status before continuing.');
      if (input.action === 'lease')
        return actionResult(
          'Reserved 127.0.0.1:' +
            reserved +
            ' for this turn. Start within 90 seconds with port ' +
            reserved +
            '. Uuli sets PORT and HOST. Use the same number for any required port flag.',
          'read'
        );
      input = { ...input, port: reserved };
    }
  }
  let profile =
    input.action === 'stop' || recipe ? undefined : await developmentFor(session, named, draft);
  if (app && intent) {
    if (
      intent.pr &&
      (intent.checkedOut !== intent.pr ||
        !intent.checkoutHead ||
        intent.checkoutHead !== (await previewRevision(session)))
    )
      return precondition(
        'Check out the requested PR in this worktree before starting the app. Its revision must still match.'
      );
    if (!named && profile) {
      const candidates = profile.launches.filter((l) => appLaunch(app, l));
      if (candidates.length > 1)
        return precondition(
          'Choose one matching configuration: ' + candidates.map((l) => l.name).join(', ')
        );
      if (candidates.length === 1) {
        named = candidates[0].name;
        profile = await developmentFor(session, named, draft);
      }
    }
    if (
      (profile && !appLaunch(app, profile.launch)) ||
      (!profile && (intent.configure || draft || !input.command || !appCommand(app, input.command)))
    )
      return precondition(
        'Only the requested app may start. Inspect folder_settings and propose one matching sandbox configuration if missing. Then start it by name.'
      );
    if (intent.port && intent.port !== (profile?.launch.services[0].port ?? input.port))
      return precondition('Use the requested port.');
    if (draft && profile?.launch !== draft)
      return precondition('Start the reviewed app configuration alone.');
  }
  const mine = previewRows().filter((row) => row.session === id);
  const stopped = previewNotices()
    .filter(
      (n) => n.session === id && (!named || n.configuration.toLowerCase() === named.toLowerCase())
    )
    .map(describeNotice)
    .join(' ');
  if (named && !profile && input.action !== 'stop' && input.action !== 'status')
    return precondition(
      'Unknown launch configuration. Use status to list this folder’s configurations.'
    );
  if (input.action === 'status' && !input.port) {
    if (mine.length) {
      if (!(await previewAllowed(turn))) return said('Check the session and command permission.');
      await Promise.all(mine.map((row) => readyUrl(id, row.port)));
    }
    const current = previewRows().filter((row) => row.session === id);
    const previous = lastOutcome(id);
    return actionResult(
      configurations(profile) +
        (current.length
          ? 'Managed server ports: ' + describeAll(current)
          : 'No managed servers in this session.') +
        (previous ? ' ' + previous : '') +
        (stopped ? ' ' + stopped : ''),
      'read'
    );
  }
  const port =
    input.port ??
    (!named && input.action !== 'start' && mine.length === 1 ? mine[0].port : undefined);
  const occupant = port ? servers.get(port) : undefined;
  if (occupant && occupant.session !== id && active(occupant))
    return precondition(conflictMessage(port!, profile));
  const old = occupant?.session === id ? occupant : undefined;
  if (input.action === 'stop') {
    if (!port && !named) return said('Choose the port or configuration to stop.');
    const matching = processes(id).filter(
      (s) => !named || s.configuration?.toLowerCase() === named.toLowerCase()
    );
    if (workerPreview(session)) {
      const owned = worker && previewAttempts.get(worker)?.launches;
      const mine = (s: Server) => s.workerPreview && owned?.has(s.controller);
      if (
        !worker ||
        worker.turnSession !== id ||
        worker.controller?.signal.aborted ||
        turn.closed ||
        turn.signal.aborted ||
        turn.write?.macCommand?.signal.aborted ||
        (port ? !old || !mine(old) : !matching.length || !matching.every(mine))
      )
        return said(
          'Only stop previews started by this step. Manage other services in the parent chat.'
        );
    }
    const name = named
      ? (matching[0]?.configuration ??
        (job?.name?.toLowerCase() === named.toLowerCase() ? job.name : undefined))
      : undefined;
    if (named && !name) return said('No matching launch in this session.');
    const changed = port
      ? !!old && active(old) && (!name || name === old.configuration)
      : !!matching.length;
    const pending =
      !worker && job && (!name || job.name === name) && (!port || job.ports.includes(port));
    // A worker can end its own process, never cancel another pending start on the same port.
    if (worker) await stopRunning(id, port, name);
    else await stopPreview(id, port, name);
    return actionResult(
      pending
        ? 'Cancelled the pending start.'
        : changed
          ? 'Stopped the selected command and its child processes.'
          : 'No matching server running.',
      pending || changed ? 'changed' : 'read'
    );
  }
  if (!(await previewAllowed(turn))) return said('Check the session and command permission.');
  if (input.action === 'status' && port) {
    const url = await readyUrl(id, port);
    const previous = lastOutcome(id, port);
    return actionResult(
      url
        ? 'Ready at ' + url
        : (!old || !active(old)) && previous
          ? previous
          : old && active(old) && old.httpStatus
            ? 'Server on port ' +
              port +
              ' returned HTTP ' +
              old.httpStatus +
              ' at ' +
              (old.readinessPath ?? '/') +
              '.' +
              hint(port)
            : (old?.exit ??
              (old
                ? 'The local HTTP page is not ready.'
                : stopped || 'No managed server at that port.')),
      'read'
    );
  }
  const restart = input.action === 'restart';
  if (named && (input.command || input.port))
    return precondition('Use the configuration name alone or a separate command and port.');
  if (restart && old?.configuration && !named)
    return precondition(
      'Restart by configuration name to keep the service settings. This will restart all its commands.'
    );
  const one = profile?.launch.services.length === 1 ? profile.launch.services[0] : undefined;
  let env =
    profile &&
    (!restart || named) &&
    ((!input.command && !input.port) ||
      (one &&
        !profile.launch.trusted &&
        (!input.command || input.command === one.command) &&
        (!input.port || input.port === one.port)))
      ? profile
      : undefined;
  const previewOnly = workerPreview(session) || resultOnly(session);
  if (previewOnly && env) {
    if (
      env.launch.trusted ||
      env.launch.services.some((s) => s.credentials.length || s.files.length || s.internet)
    )
      return precondition('Review this configuration in a work session.');
    if (needsSetup(session.folder, env.launch))
      return precondition(
        worker && workerMode(session) === 'auto'
          ? 'This configuration needs dependencies. Use run_command for ' +
              env.launch.install +
              ' at the checkout root. Start by name after success. If blocked, stop and report it. Do not retry or replace the configuration.'
          : 'This checkout needs dependency setup in a work session before it can preview.'
      );
  }
  if (app && profile && !env)
    return precondition('Start the matching configuration by name alone.');
  if (named && !env) return precondition('Check the configuration name.');
  if (
    restarting &&
    processes(id).some((s) => !previewAttempts.get(worker!)?.launches.has(s.controller))
  )
    return precondition('Restart only a preview started by this step.');
  if (restart && !env && !old)
    return precondition('Choose a running server or configuration to restart.');
  let command = restart
    ? automatic && input.command
      ? input.command
      : old?.command
    : input.command;
  const originalCommand = command;
  const manager =
    automatic && command && !env && !restart && !recipe
      ? viteScript(session.folder, command)
      : undefined;
  if (recipe && port) command = recipe.command.replaceAll('{port}', String(port));
  if (manager === 'npm') command += ' --';
  if (
    automatic &&
    !recipe &&
    command &&
    port &&
    (manager || /^(?:npx |pnpm exec |bunx )?vite(?: (?:preview|dev|serve))?$/.test(command.trim()))
  )
    command += ' --host 127.0.0.1 --port ' + port + ' --strictPort';
  if (
    !env &&
    ((!port && !resultOnly(session) && !workerPreview(session)) ||
      !command ||
      /[\r\n]/.test(command))
  )
    return precondition('Provide the foreground command and loopback port with start.');
  if (projectPreview(session)) {
    if (!env && (!port || !command || !previewCommand(command, port)))
      return precondition('Use a saved preview or a foreground dev script with a loopback port.');
    if (env && needsSetup(session.folder, env.launch))
      return precondition('Install dependencies in a work session before previewing.');
  }
  let services = env?.launch.services ?? [
    {
      name: 'App',
      port,
      command: command!,
      files: [],
      credentials: [],
      ...(recipe && { readinessPath: recipe.path, launchUrl: recipe.path })
    }
  ];
  if (
    process.platform !== 'darwin' &&
    (!desktopBoxAvailable() ||
      env?.launch.trusted ||
      (!automatic && env?.launch.install) ||
      services.some(
        (s) => !s.port || s.internet || s.files.length || s.credentials.length || needsReview(s)
      ))
  ) {
    return precondition(
      'Use an explicit port and an offline service without setup, private files or credentials.'
    );
  }
  const target = env?.launch.target;
  const ports = [
    ...new Set([...services.map((s) => s.port), target].filter((v): v is number => !!v))
  ];
  const name = env?.launch.name;
  const commands = services.map((s) => s.command.trim());
  const sameName = (other?: string) => !!name && name.toLowerCase() === other?.toLowerCase();
  // Reserve the worktree before the first asynchronous approval, including automatic ports.
  const waiting = jobs.get(id);
  if (waiting) return actionResult(pendingStatus(waiting), 'read');
  for (const job of jobs.values()) {
    if (
      job.folder === session.folder &&
      (sameName(job.name) || job.commands.some((command) => commands.includes(command)))
    )
      return precondition('This preview is already starting in another chat for this worktree.');
    for (const p of ports)
      if (job.ports.includes(p)) return precondition(conflictMessage(p, profile));
  }
  const matching = launches().filter(
    (s) =>
      (s.session === id || s.folder === session.folder) &&
      (sameName(s.configuration) || commands.includes(s.command.trim()))
  );
  const previous = matching.filter(active);
  if (previous.some((s) => s.session !== id))
    return precondition(
      'This preview is already running in another chat for this worktree. Stop it in that chat before starting it here.'
    );
  const other = previous.find((s) => (name ? !sameName(s.configuration) : !!s.configuration));
  if (other)
    return ports.includes(other.port)
      ? precondition(conflictMessage(other.port, profile))
      : precondition(
          'This command is already running under another configuration. Stop it before starting it here.'
        );
  if (previous.length && !restart) {
    const rows = previewRows().filter((row) =>
      previous.some((s) => s.token === (row.launchId ?? row.token))
    );
    return actionResult(
      'This preview is already running. ' +
        (rows.length ? describeAll(rows) : 'Waiting for a local address.'),
      'read'
    );
  }
  const cancel = new AbortController();
  const currentJob = {
    origin: {
      branch: session.worktree?.branch ?? '',
      run: worker?.run?.id ?? turn.teamRun,
      at: Date.now()
    },
    chat: session.chat,
    folder: session.folder,
    commands,
    ports,
    name,
    cancel,
    waiting: true
  };
  let portClaim = !env && !restart && port ? claimPreviewPort(id, turn.signal, port) : undefined;
  jobs.set(id, currentJob);
  const started: Server[] = [];
  let keep = false;
  let reason = '';
  const conflict = (port: number) => {
    reason = 'The port is already in use.';
    return conflictMessage(port, profile);
  };
  const failure = (detail: string) => {
    reason = detail;
    return said(detail);
  };
  let stage: 'bindings' | 'files' | 'install' | 'launch' = 'bindings';
  const cancelled = () =>
    cancel.signal.aborted ||
    turn.signal.aborted ||
    turn.closed ||
    turn.write?.macCommand?.signal.aborted;
  try {
    if (
      process.platform === 'darwin' &&
      env &&
      !target &&
      services.length === 1 &&
      !services[0].port &&
      !env.launch.trusted &&
      !services[0].internet &&
      !services[0].files.length &&
      !services[0].credentials.length &&
      commands[0] === 'npm run dev -w @uuli/core'
    ) {
      const assigned = await reservePreviewPort(
        id,
        turn.signal,
        (p) => servers.has(p) || [...jobs.values()].some((j) => j.ports.includes(p))
      );
      if (!assigned || !(portClaim = claimPreviewPort(id, turn.signal, assigned)))
        return precondition('Preview port unavailable.');
      services = [{ ...services[0], port: assigned }];
      ports.push(assigned);
    }
    if (recipe && !portClaim) {
      reason = 'The preview port reservation expired.';
      return precondition(reason);
    }
    await Promise.all(matching.filter((s) => !active(s)).map((s) => s.done));
    for (const p of ports) {
      const existing = servers.get(p);
      if (existing && active(existing)) {
        if (!previous.some((s) => s.controller === existing.controller))
          return precondition(conflict(p));
      } else if (
        !portClaim &&
        (portReserved(p) || (process.platform === 'darwin' && (await listeners(p)).stdout.trim()))
      )
        return precondition(conflict(p));
    }
    if (
      retry &&
      (!env ||
        notices.get(noticeKey(id, env.launch.name)) !== retry ||
        retry.folder !== env.ctx.path[0].id)
    )
      return said('This preview changed. Check its status.');
    if (env && !env.draft && session.worktree) {
      stage = 'files';
      const missing = missingPreviewFiles(session.worktree, services);
      if (missing.length) {
        const notice = notifyPreview(session, env, 'missing_folder', missing);
        if (notice !== retry || !retry.omit) return said(describeNotice(notice));
        const omit = new Set(retry.omit);
        services = services.map((s) => ({ ...s, files: s.files.filter((f) => !omit.has(f)) }));
      } else if (retry?.omit) {
        notices.delete(noticeKey(id, env.launch.name));
        return said('The missing folders are available again. Start the saved preview normally.');
      }
      stage = 'bindings';
    }
    const install =
      !previewOnly && !projectPreview(session) && env && needsSetup(session.folder, env.launch)
        ? env.launch.install
        : '';
    const fields = await launchFields(turn, env, services, install);
    if (!fields) return precondition('Enable connected tools to use Keychain variables.');
    if (retry?.omit) fields['Skipped this launch'] = retry.omit.join('\n');
    if (cancel.signal.aborted) return failure('Startup cancelled.');
    const privateSettings = services.some(needsReview);
    const trusted = env?.launch.trusted === true;
    const internet = !trusted && services.some((s) => s.internet === true);
    const protectedLaunch = trusted || privateSettings || internet;
    const revision = trusted ? await previewRevision(session) : undefined;
    if (trusted && !revision)
      return precondition(
        'Uuli could not verify the worktree revision. Check Git status before starting.'
      );
    const followsCommits =
      trusted && !!revision && !intent?.checkoutHead && (await followsLocal(session, revision));
    const dirty = trusted && !(await previewClean(session));
    if (projectPreview(session)) {
      fields.Project = session.shown;
      if (dirty)
        return precondition(
          'Trusted previews need a clean project checkout. Check Git status before starting.'
        );
    }
    if (trusted)
      fields.Revision = revision!.slice(0, 12) + (dirty ? ' · local edits or unknown status' : '');
    // A partial launch must never grant future access to omitted files.
    const trust =
      !retry?.omit &&
      !dirty &&
      protectedLaunch &&
      env &&
      turn.mode === 'auto' &&
      (await previewAllowed(turn, 'dev-server'))
        ? await privateAccess(session, env)
        : undefined;
    if (trust?.revisionOnly)
      fields['Review required'] =
        'The checkout changed. Approval applies only to ' +
        trust.head.slice(0, 12) +
        ' with these settings and this account.';
    const remember:
      | { selected?: 'session' | 'always'; sessionDefault?: boolean; revisionOnly?: boolean }
      | undefined = trust
      ? {
          revisionOnly: trust.revisionOnly,
          sessionDefault: !trust.revisionOnly && env?.launch.access === 'session'
        }
      : undefined;
    if (cancel.signal.aborted) return failure('Startup cancelled.');
    const first = services[0];
    const setup: { save?: boolean } | undefined = env?.draft ? {} : undefined;
    if (setup && env) {
      fields.Project = env.project;
      fields.Browser = intent?.browser ?? env.launch.browser;
      if (intent?.pr)
        fields.Revision = 'PR #' + intent.pr + ' · ' + intent.checkoutHead!.slice(0, 10);
      if (!internet) fields['Internet access'] = 'Off';
    }
    const startKey =
      trust?.reusable && !restart ? JSON.stringify([id, trust.stamp, trust.reusable]) : undefined;
    const firstAttempt = !intent?.used?.has('dev-server');
    // Saved services and restarts keep their checked settings and port ownership.
    if (automatic && commands.some(workerPublishCommand)) return said('Workers cannot publish.');
    const grant =
      automatic && !protectedLaunch && !setup
        ? automatic
        : worker &&
            (workerMode(session) ?? turn.mode) === 'auto' &&
            !env &&
            !restart &&
            first.port &&
            previewCommand(first.command, first.port)
          ? workerPreviewSignal(session)
          : undefined;
    if (
      grant &&
      !portClaim &&
      !env &&
      !(restarting && old && previewAttempts.get(worker!)?.launches.has(old.controller))
    )
      return precondition(
        'Use dev_server lease, then start with its port. For a project that reads PORT, omit port to reserve one automatically.'
      );
    const attempt: PreviewAttempt | undefined =
      worker &&
      (previewAttempts.get(worker) ?? {
        starts: 0,
        finished: false,
        launches: new WeakSet<AbortController>()
      });
    if (worker && attempt) {
      if (attempt.finished) return said(finishedNote);
      if (attempt.starts && !grant)
        return said(
          workerPreviewSignal(session)
            ? 'This command is outside the approved preview. ' + retryWorkerStart
            : 'The preview approval ended. Check team access.'
        );
      if (attempt.starts >= 6) return said('This turn used all six preview starts.');
      if (automatic && !restart) attempt.last = originalCommand;
      attempt.starts++;
      attempt.finished = !grant || (!automatic && attempt.starts >= 2);
      previewAttempts.set(worker, attempt);
    }
    const approved = await approvePreview(
      turn,
      {
        kind: 'dev-server',
        workerGrant: grant,
        port: first.port ?? 0,
        command: first.command,
        configuration: name,
        setup,
        app,
        privateSettings,
        trusted,
        internet,
        remember: setup ? undefined : remember,
        startKey,
        reusable: trust?.reusable,
        restart,
        explicitReview: !!env && env.launches[0] !== env.launch
      },
      setup
        ? 'Set up and start ' + name + '?'
        : trusted
          ? 'Run these services as your Mac user?'
          : internet
            ? privateSettings
              ? 'Start with internet access and private variables?'
              : 'Start with internet access?'
            : privateSettings
              ? 'Start with private variables?'
              : restart
                ? 'Restart this preview?'
                : services.length > 1
                  ? 'Start these services?'
                  : 'Start a development server?',
      process.platform !== 'darwin'
        ? 'Run offline in a temporary copy until stopped or the session ends. Changes to the copy are discarded. The preview will be available on this computer through a local port.'
        : workerPreview(session)
          ? 'Run locally with read-only access to the working copy until stopped or the session ends. Your agent can inspect the page. Manage it from the parent chat.'
          : projectPreview(session)
            ? trusted
              ? 'These saved commands run outside the sandbox as your Mac user. They can change files across your Mac, use credentials, access the internet and expose servers to your network.'
              : 'Run in the sandbox in your linked project. These commands can change project files.' +
                (internet ? ' They can connect to the internet and local network.' : '') +
                (privateSettings ? ' They can read the listed files and credentials.' : '')
            : (setup ? 'Run in this isolated worktree’s sandbox. ' : '') +
              (protectedLaunch
                ? (trusted
                    ? 'These commands, including package install scripts, run outside the sandbox. They can change files across your Mac, use credentials, access the internet and expose servers to your network. '
                    : internet
                      ? 'Online services and their child processes can connect to the internet and local network. They can send project data and credentials they can read. '
                      : '') +
                  (privateSettings
                    ? 'Each command and its children can read the listed files and credentials. Private files are linked until the command stops.'
                    : trusted
                      ? ''
                      : 'Commands can edit this worktree.') +
                  (dirty
                    ? ' Local changes or unknown Git status require a one-time decision.'
                    : turn.mode === 'auto' && !trust
                      ? ' This revision needs one-time review because its source could not be verified as internal.'
                      : '')
                : 'These commands can edit this worktree. They run in the sandbox until stopped or the session ends.'),
      fields,
      cancel.signal
    );
    currentJob.waiting = false;
    if (!approved || cancel.signal.aborted) {
      if (cancel.signal.aborted || turn.signal?.aborted) reason = 'Startup cancelled.';
      else if (approved === null) reason = 'Preview review was blocked.';
      else if (
        grant?.aborted ||
        (!turn.write?.previewIntent?.declined && !(await previewAllowed(turn)))
      )
        reason = 'Session or preview settings changed.';
      else reason = 'Approval was declined, cancelled or expired. Do not retry.';
      if (env) record('chat.environment', { phase: 'launch', outcome: 'cancelled' });
      return said('The server command did not run. ' + reason);
    }
    const allowed = async () =>
      !cancelled() &&
      (!grant || (!grant.aborted && workerPreviewSignal(session) === grant)) &&
      (await previewAllowed(turn, approved === 'auto' ? 'dev-server' : undefined)) &&
      (!app || !intent?.checkoutHead || (await previewRevision(session)) === intent.checkoutHead) &&
      (!env || (await sameEnvironment(session, env))) &&
      (!trust || (await previewRevision(session)) === trust.head) &&
      (!trusted ||
        ((await previewRevision(session)) === revision &&
          (dirty || (await previewClean(session)))));
    if (!(await allowed())) return failure('Session or preview settings changed.');
    if (env && setup?.save) {
      const folder = env.ctx.path[0].id;
      try {
        await saveDefaults(folder, { ...env.defaults, development: env.config }, env.defaults);
      } catch {
        return said(
          'Folder settings changed or could not be saved. Inspect them again before starting.'
        );
      }
      const saved = await developmentFor(session, env.launch.name);
      if (!saved || saved.stamp !== env.stamp)
        return said('The saved launch changed. Nothing ran.');
      env = saved;
      if (intent) delete intent.draft;
      if (!(await allowed())) return failure('Session or preview settings changed.');
    }
    if (env && trust && !trust.revisionOnly && remember?.selected === 'always') {
      const updated = await allowAlways(session, env);
      if (!updated)
        return said(
          'The folder changed. Review launch permissions in Folder Settings and start again.'
        );
      env = updated;
    }
    if (trust && remember?.selected === 'session') allowSession(id, trust.stamp);
    if (retry && notices.get(noticeKey(id, retry.configuration)) !== retry)
      return said('The preview changed. Check its status.');
    if (restart) await stopRunning(id, name ? undefined : port, name);
    stage = 'files';
    const paths = services.flatMap((service) => service.files);
    if (privateSettings && install && session.worktree)
      await checkPreviewFiles(session.worktree, paths);
    if (trusted && install) {
      stage = 'install';
      const log = previewLog([], true);
      const release = track({
        chat: session.chat,
        session: id,
        port: 0,
        service: 'Installing dependencies',
        token: randomUUID(),
        configuration: name,
        snapshot: log.snapshot,
        stop: () => cancel.abort()
      });
      const watch = onSessionChange(() => {
        void allowed()
          .then((ok) => {
            if (!ok) cancel.abort();
          })
          .catch(() => cancel.abort());
      });
      let done = false;
      try {
        const result = await runTrustedPreview(
          {
            folder: session.folder,
            argv: ['/bin/bash', '--noprofile', '--norc', '-c', install],
            signal: AbortSignal.any([turn.signal, cancel.signal, turn.write!.macCommand!.signal]),
            preview: {
              onGroup: () => {},
              port: 0,
              evidence: log,
              remaining: () => previewRemaining(session),
              developer: !!session.developerSession
            }
          },
          true
        );
        done = result.started && result.code === 0;
        if (!done) {
          record('chat.environment', { phase: 'launch', outcome: 'failed' });
          return withLogs(said('Dependency setup failed. The preview was not started.'), [
            log.read()
          ]);
        }
      } finally {
        watch();
        log.finish();
        release(done || cancelled() ? undefined : 'Dependency setup failed.');
      }
    } else if (install) {
      stage = 'install';
      const { runCommand } = await import('./writes.ts');
      const result = await runCommand(
        { ...turn, signal: AbortSignal.any([turn.signal, cancel.signal]) },
        install,
        undefined,
        undefined
      );
      if (!result.commandSucceeded) {
        record('chat.environment', { phase: 'launch', outcome: 'failed' });
        return {
          ...result,
          notes: [...result.notes, 'Dependency setup did not finish. The preview was not started.']
        };
      }
    }
    if (!(await allowed())) return failure('Session or preview settings changed.');
    stage = 'bindings';
    const environment = env;
    const settings = environment
      ? await Promise.all(
          services.map(async (service) => ({
            trusted,
            internet: trusted || service.internet === true,
            variables: await serverVariables(turn, environment, service),
            ...(!session.worktree && {
              files: await projectPreviewFiles(session.folder, service.files)
            }),
            workerBindings: service.files.some(
              (f) => /(^|\/)\.dev\.vars(\.|$)/.test(f) && /\.(example|sample|template)$/.test(f)
            )
          }))
        )
      : [];
    for (const p of ports) {
      const existing = servers.get(p);
      if (
        (existing && active(existing)) ||
        (!portClaim &&
          (portReserved(p) ||
            (process.platform === 'darwin' && (await listeners(p)).stdout.trim())))
      )
        return said(conflict(p));
      if (existing && servers.get(p) === existing) servers.delete(p);
    }
    if (!(await allowed()) || cancelled()) return failure('Session or preview settings changed.');
    stage = 'files';
    if (privateSettings && session.worktree) await checkPreviewFiles(session.worktree, paths);
    if (cancelled() || (protectedLaunch && !(await allowed())))
      return failure('Session or preview settings changed.');
    const live: Session | null = await previewSession(session);
    if (
      !live ||
      live.id !== session.id ||
      live.folder !== session.folder ||
      (!live.commandsFine && !projectPreview(live)) ||
      cancelled()
    )
      return failure('Session or preview settings changed.');
    if (owner) owner.previewProof = undefined;
    const tree = owner && (await previewTree(session.folder));
    if (owner && !tree) return said('Cannot verify the preview checkout. No launch was recorded.');
    const developer = live.preset?.native ? live.preset.native.developer : undefined;
    for (const [index, service] of services.entries()) {
      const spec = {
        origin: currentJob.origin,
        readinessPath: service.readinessPath,
        acceptedStatuses: service.acceptedStatuses,
        launchUrl: service.launchUrl,
        port: service.port ?? 0,
        command: service.command,
        dynamic: !service.port,
        configuration: name,
        service: env ? service.name : undefined,
        target,
        browser: env?.launch.browser
      };
      const lease =
        environment && session.worktree
          ? linkPreviewFiles(session.worktree, service.files)
          : undefined;
      try {
        started.push(
          supervise(
            live,
            spec,
            environment
              ? async () => {
                  if (!(await authorized(session, developer))) return false;
                  const reason = !(await sameEnvironment(session, environment))
                    ? 'settings_changed'
                    : trusted && !followsCommits && (await previewRevision(session)) !== revision
                      ? 'revision_changed'
                      : undefined;
                  if (!reason) return true;
                  if (active(started[index])) notifyPreview(session, environment, reason);
                  return false;
                }
              : () => authorized(session, developer),
            environment
              ? { ...settings[index], ...lease, portClaim, grant }
              : portClaim || grant
                ? { variables: {}, workerBindings: false, portClaim, grant }
                : undefined
          )
        );
        attempt?.launches.add(started[index].controller);
      } catch (error) {
        lease?.release();
        throw error;
      }
    }
    stage = 'launch';
    const launched = () =>
      previewRows().filter(
        (r) =>
          r.session === id && started.some((s) => s.controller === servers.get(r.port)?.controller)
      );
    const deadline = worker ? Date.now() + 45000 : Infinity;
    const wake = new AbortController();
    for (const s of started) void s.done.then(() => wake.abort());
    const waiting = AbortSignal.any([wake.signal, cancel.signal, turn.signal]);
    while (true) {
      if (cancelled()) return failure('Startup cancelled.');
      if (Date.now() >= deadline) {
        record('chat.environment', { phase: 'launch', outcome: 'failed', issue: 'timeout' });
        reason = 'Timed out waiting for HTTP readiness.';
        for (const s of started) s.failure ??= 'timeout';
        return said(
          'The preview did not serve HTTP on the expected loopback port within 45 seconds. Check logs and whether the script reads PORT or needs an explicit port flag. Do not guess another port.'
        );
      }
      const failed = started.find((s) => s.exit || !active(s));
      if (failed) {
        reason = exitReason(failed);
        // The attempt never became ready. Only the identical trusted start can retry.
        if (
          intent &&
          firstAttempt &&
          startKey &&
          approved === 'auto' &&
          !cancelled() &&
          !failed.controller.signal.aborted
        )
          intent.failedStart = startKey;
        record('chat.environment', {
          phase: 'launch',
          outcome: 'failed',
          issue: failed.failure ?? failed.evidence.issue() ?? 'unknown'
        });
        return withLogs(
          said(
            (privateSettings && session.worktree
              ? 'Uuli linked the selected files before launch and removes those links on exit. Do not copy files into this worktree. '
              : '') +
              (failed.service ?? 'Server') +
              ' stopped. ' +
              (failed.exit ?? 'Check the session permissions.') +
              (attempt && !attempt.finished && grant && !grant.aborted
                ? automatic
                  ? ' Fix the error and start again with a new lease.'
                  : ' ' + retryWorkerStart
                : '')
          ),
          [failed.evidence.read()]
        );
      }
      await delay(400, undefined, { signal: waiting }).catch(() => {});
      if (waiting.aborted) continue;
      await Promise.all(
        started.filter((s) => !s.dynamic && !s.ready).map((s) => readyUrl(id, s.port))
      );
      const rows = launched();
      const required = target ?? (recipe ? port : undefined);
      const page = rows.find((row) => row.port === required);
      if (page && !page.ready && page.httpStatus === 401) {
        if (env || worker) record('chat.environment', { phase: 'launch', outcome: 'failed' });
        return failure(
          'HTTP 401. The requested page requires authentication. No preview was saved.'
        );
      }
      if (
        !started.every((s) =>
          rows.some((r) => servers.get(r.port)?.controller === s.controller && r.httpStatus)
        )
      )
        continue;
      if (target && !rows.some((r) => r.port === target && r.httpStatus)) continue;
      // A 404 on a helper port cannot decide whether the app is ready.
      if (!previewSettled(rows, target)) continue;
      const primary = target
        ? rows.find((r) => r.port === target)
        : rows.filter((r) => r.ready).length === 1
          ? rows.find((r) => r.ready)
          : undefined;
      if (
        primary &&
        turn.write?.previewIntent?.server &&
        (approved === 'auto' || protectedLaunch || setup)
      )
        turn.write.previewIntent.startedToken = primary.token;
      if (env || worker)
        record('chat.environment', {
          phase: 'launch',
          outcome: (primary ? primary.ready : rows.some((r) => r.ready)) ? 'ready' : 'failed',
          issue: rows
            .filter((r) => (r.httpStatus ?? 0) >= 500)
            .map((r) => servers.get(r.port)?.evidence.issue())
            .find(Boolean)
        });
      if (name && env && !env.draft && !retry?.omit && started.every(active))
        rememberPreview(id, name, env.ctx.path[0].id);
      if (cancelled() || !started.every(active))
        return failure('The preview stopped during startup.');
      if (recipe) {
        if (!primary?.ready || !primary.token)
          return failure(
            page?.httpStatus
              ? 'The requested page returned HTTP ' + page.httpStatus + '. No preview was saved.'
              : 'The app did not answer on the requested path. No preview was saved.'
          );
        if (owner) {
          if (
            !tree ||
            workers.get(session.chat) !== owner ||
            owner.controller?.signal.aborted ||
            (await previewTree(session.folder)) !== tree ||
            !(await allowed()) ||
            cancelled() ||
            previewToken(id, primary.port) !== primary.token
          )
            return failure('The checkout or access changed. Verify the finished app again.');
          const launch = servers.get(primary.port);
          const proof = { ...recipe, token: primary.token, tree };
          if (launch?.issuer) launch.pendingProof = proof;
          else owner.previewProof = proof;
        }
      }
      if (name) notices.delete(noticeKey(id, name));
      outcomes.delete(id);
      for (const s of started) s.published = true;
      keep = true;
      if (attempt && !automatic) attempt.finished = true;
      return actionResult(
        (primary?.ready
          ? 'Server ready at ' + localPreviewUrl(primary.port, primary.launchUrl) + '. '
          : '') +
          describeAll(rows) +
          (started.some((s) => s.pendingProof)
            ? ' Inspect the requested path with dev_server inspect before reporting a verified preview.'
            : '') +
          (started.some((s) => s.dynamic) ? '. Check status for additional ports.' : ''),
        'changed'
      );
    }
  } catch (error) {
    if (!env) throw error;
    record('chat.environment', { phase: 'launch', outcome: 'failed' });
    const message =
      error instanceof PreviewFileError
        ? error.message
        : stage === 'files'
          ? 'Uuli could not safely link the selected ignored files. Check .gitignore and existing worktree paths.'
          : stage === 'bindings'
            ? 'A Keychain grant or selected template is invalid. Check Credentials and the service’s template selections.'
            : stage === 'install'
              ? 'Dependency installation failed before any private files were linked. Check package access.'
              : 'Could not start the managed process. Check the launch command and ports.';
    return said(
      message + ' Uuli manages private files at launch. Do not copy them or ask for their contents.'
    );
  } finally {
    if (!keep)
      await Promise.all(
        started.map((s) => {
          s.controller.abort();
          return s.done;
        })
      );
    portClaim?.release();
    if (!keep) {
      const fallback = {
        install: 'Dependency setup failed.',
        files: 'Preview file setup failed.',
        bindings: 'Preview setup failed.',
        launch: 'The server could not start.'
      };
      rememberOutcome(
        id,
        ports,
        reason || (cancel.signal.aborted ? 'Startup cancelled.' : fallback[stage])
      );
    }
    jobs.delete(id);
  }
}
