import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { run } from '@uuli/platform';
import { memory } from '@uuli/memory';
import type { AccessChoice } from '@uuli/contract';
import { effectiveSession } from './mode.ts';
import { approvePreview, previewAllowed } from './preview-approval.ts';
import { runBoxed } from './box.ts';
import { said, actionResult } from './lines.ts';
import type { LiveTurn } from './turn.ts';
import { remainingFor, type Session } from './session.ts';

type Spec = { command: string; port: number };
type Server = Spec & {
  group?: number;
  session: string;
  chat: string;
  token: string;
  ready: boolean;
  httpStatus?: number;
  controller: AbortController;
  done: Promise<void>;
  exit?: string;
};
type Input = Partial<Spec> & { action: 'start' | 'restart' | 'status' | 'stop' };
const state = globalThis as typeof globalThis & { uuliServers?: Map<number, Server> };
const servers = (state.uuliServers ??= new Map<number, Server>());
const preparing = new Set<number>();
// An approval holds a port, but no process has started. Keep that distinction
// visible even when the provider checks status while the first call is pending.
const approvals = new Map<string, { port: number; cancel: AbortController }>();
function pendingStatus(port: number) {
  return (
    'Waiting for your approval to start the server on port ' +
    port +
    '. The command has not run. Wait for the decision in this chat. Do not retry or switch ports.'
  );
}
const address = (port: number) => 'http://127.0.0.1:' + port + '/';

export function ownsListener(output: string, group: number, port: number) {
  let owner = 0,
    found = false;
  for (const line of output.split('\n')) {
    if (line.startsWith('p')) owner = 0;
    if (line.startsWith('g')) owner = Number(line.slice(1));
    if (line.startsWith('n')) {
      if (!group || owner !== group || line !== 'n127.0.0.1:' + port) return false;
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
function active(s: Server) {
  return !s.exit && !s.controller.signal.aborted;
}
export function previewRows() {
  return [...servers.values()]
    .filter(active)
    .map(({ chat, session, port, token, ready, httpStatus }) => ({
      chat,
      session,
      port,
      token,
      ready,
      httpStatus
    }));
}
export function previewToken(id: string, port: number) {
  const s = servers.get(port);
  return s && active(s) && s.session === id ? s.token : undefined;
}
export async function readyUrl(id: string, port: number) {
  const s = servers.get(port);
  if (s?.session !== id) return;
  if (!s?.group || s.controller.signal.aborted || s.exit) return;
  const owned = async () => ownsListener((await listeners(s.port)).stdout, s.group!, s.port);
  if (!(await owned())) return;
  const url = address(s.port);
  // No proxy, credentials, response body or redirects. Check ownership again after probing.
  const response = await run(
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
    s.ready = s.httpStatus < 300;
    if (s.ready) return url;
  }
}

export async function stopPreview(id: string, port?: number) {
  const pending = approvals.get(id);
  if (pending && (port === undefined || port === pending.port)) pending.cancel.abort();
  const matches = [...servers.values()].filter(
    (s) => s.session === id && (port === undefined || s.port === port)
  );
  await Promise.all(
    matches.map(async (s) => {
      s.controller.abort();
      await s.done;
      if (servers.get(s.port) === s) servers.delete(s.port);
    })
  );
}

async function authorized(session: Session) {
  const current = await effectiveSession(session.chat);
  const access = await (await memory()).getSetting<AccessChoice>('access');
  return (
    !!access?.liveReads &&
    !!access.liveWrites &&
    !access.privateMode &&
    current?.id === session.id &&
    current.folder === session.folder &&
    !!current.commandsFine
  );
}

// Only a reviewed foreground command can be supervised. Never accept a PID from the model.
export function supervise(session: Session, spec: Spec, valid = () => authorized(session)) {
  if (
    servers.has(spec.port) ||
    !Number.isInteger(spec.port) ||
    spec.port < 1024 ||
    spec.port > 65535
  )
    throw new Error('Unavailable preview');
  const controller = new AbortController();
  const s: Server = {
    ...spec,
    chat: session.chat,
    session: session.id,
    token: randomUUID(),
    ready: false,
    controller,
    done: Promise.resolve()
  };
  servers.set(s.port, s);
  const timer = setInterval(
    () =>
      void valid()
        .then((ok) => {
          if (!ok) controller.abort();
        })
        .catch(() => controller.abort()),
    2000
  );
  timer.unref();
  s.done = runBoxed({
    folder: session.folder,
    argv: ['/bin/bash', '--noprofile', '--norc', '-c', spec.command],
    signal: controller.signal,
    preview: {
      port: s.port,
      remaining: () => remainingFor(session),
      onGroup: (pid) => (s.group = pid)
    }
  })
    .then((r) => {
      s.exit = r.started
        ? 'Server exited' + (r.code === null ? '' : ' with code ' + r.code) + '.'
        : 'The server could not start.';
    })
    .catch(() => {
      s.exit = 'The server could not start.';
    })
    .finally(() => {
      clearInterval(timer);
      if (controller.signal.aborted || !remainingFor(session)) {
        if (servers.get(s.port) === s) servers.delete(s.port);
      } else
        setTimeout(() => {
          if (servers.get(s.port) === s) servers.delete(s.port);
        }, 60_000).unref();
    });
  return s;
}

function rootStatus(server: Server) {
  return (
    'The server is running on port ' +
    server.port +
    '. HEAD / returned HTTP ' +
    server.httpStatus +
    '. Browser preview needs a successful response at /.'
  );
}

export async function manageServer(turn: LiveTurn, input: Input) {
  const session = turn.write?.session;
  if (!session?.worktree || turn.chat !== session.chat)
    return said('Use an isolated work session.');
  const id = session.id;
  const mine = previewRows().filter((row) => row.session === id);
  const pending = approvals.get(id);
  if (input.action === 'status' && pending && input.port === pending.port)
    return actionResult(pendingStatus(pending.port), 'read');
  if (input.action === 'status' && !input.port)
    return actionResult(
      (pending ? pendingStatus(pending.port) + ' ' : '') +
        (mine.length
          ? 'Managed server ports: ' +
            mine
              .map(
                (row) =>
                  row.port +
                  (row.ready
                    ? ' (ready)'
                    : row.httpStatus
                      ? ' (HTTP ' + row.httpStatus + ' at /)'
                      : ' (starting)')
              )
              .join(', ') +
            '. Check status by port for readiness.'
          : 'No managed servers in this session.'),
      'read'
    );
  const port =
    input.port ?? (input.action !== 'start' && mine.length === 1 ? mine[0].port : undefined);
  if (!port) return said('Specify the server port.');
  const old = servers.get(port);
  if (old && old.session !== id) return said('This port is unavailable.');
  if (input.action === 'stop') {
    const running = old && active(old);
    const cancelling = pending?.port === port;
    await stopPreview(id, port);
    return actionResult(
      (cancelling ? 'Cancelled the pending start. ' : '') +
        'No server running in this session on port ' +
        port +
        '.',
      running || cancelling ? 'changed' : 'read'
    );
  }
  if (!(await previewAllowed(turn))) return said('Check the session and command permission.');
  if (input.action === 'status') {
    const url = await readyUrl(id, port);
    if (!url && old?.httpStatus && active(old) && !old.ready)
      return actionResult(rootStatus(old), 'read');
    return actionResult(
      url
        ? 'Ready at ' + url
        : (old?.exit ??
            (old ? 'The local HTTP page is not ready.' : 'No managed server at that port.')),
      'read'
    );
  }
  const waiting = approvals.get(id);
  if (waiting) return actionResult(pendingStatus(waiting.port), 'read');
  if (preparing.has(port) || (input.action === 'start' && old && !old.exit))
    return said('A server is already starting or running at that port.');
  const command = input.action === 'restart' ? old?.command : input.command;
  if (!command || /[\r\n]/.test(command))
    return said('Provide the foreground command and loopback port with start.');
  preparing.add(port);
  try {
    const cancel = new AbortController();
    approvals.set(id, { port, cancel });
    const approved = await approvePreview(
      turn,
      { kind: 'dev-server', port, command, restart: input.action === 'restart' },
      input.action === 'restart'
        ? 'Restart the development server?'
        : 'Start a development server?',
      'This command can edit this worktree. It runs in the sandbox until you stop the server or end the session.',
      { Command: command, Address: address(port) },
      cancel.signal
    ).finally(() => approvals.delete(id));
    if (!approved || cancel.signal.aborted)
      return said(
        'The server command did not run. Approval was declined, cancelled or expired. Do not retry.'
      );
    if (servers.get(port) !== old) return said('Server changed. Check status.');
    if (old) await stopPreview(id, port);
    if ((await listeners(port)).stdout.trim())
      return said(
        'Port already occupied. Choose a different port. Nothing was stopped on that port.'
      );
    if (!(await previewAllowed(turn, approved === 'auto' ? 'dev-server' : undefined)))
      return said('Session changed.');
    const s = supervise(session, { command, port });
    if (approved === 'auto' && turn.write?.previewIntent)
      turn.write.previewIntent.startedToken = s.token;
    for (let i = 0; i < 30 && !s.exit; i++) {
      if (turn.signal.aborted || turn.closed || turn.write?.macCommand?.signal.aborted) {
        await stopPreview(id, port);
        return said('Startup cancelled.');
      }
      await delay(400);
      const url = await readyUrl(id, port);
      if (s.httpStatus && !s.ready && active(s)) return actionResult(rootStatus(s), 'changed');
      if (url)
        return actionResult(
          'Server ready at ' + url + ' until stopped or this session ends.',
          'changed'
        );
    }
    if (!s.exit) {
      await stopPreview(id, port);
      return said('Startup timed out. Check the command, dependencies and port.');
    }
    return said(
      s.exit ??
        'Server did not become ready on the requested port and was stopped. Check dependencies, command and port.'
    );
  } finally {
    preparing.delete(port);
  }
}
