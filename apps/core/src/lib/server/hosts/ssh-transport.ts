import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, writeFile, readFile, mkdtemp } from 'node:fs/promises';
import { join } from 'node:path';
import type { AccessChoice } from '@uuli/contract';
import { memory, uuliHome } from '@uuli/memory';
import { openSSH, sshPath, needsGitKeyscan } from '@uuli/platform';
import { activeDeadline } from '../decision-time.ts';
import { projectKey } from '../folder-defaults.ts';
import { addable } from '../live/write-scope.ts';
import { checkoutIdentity } from '../live/checkout-identity.ts';
import { sharingSignal } from '../mcp-grants.ts';
import { selectionKey, binding, terminalState } from './selection.ts';
import { openGate } from '../gate/index.ts';
import { recorded } from '../ai/ledger.ts';
import { macDesktop, worktreeDesktop } from '../homes.ts';
import { safeName } from './ssh-discovery.ts';
import type { Destination, SSHHost } from './types.ts';

const digest = (text: string) => createHash('sha256').update(text).digest('hex');
const quote = (word: string) => "'" + word.replaceAll("'", "'\\''") + "'";
const fail = () => Error('Check the project host, sign-in and verified host key.');
export { selectionKey };
export const safeFolder = (s: string) =>
  /^~?\//.test(s) && !/[\x00-\x1f\x7f]/.test(s) && s.length <= 1024;
export function hostKey(line: string) {
  if (!/^ssh-ed25519 [A-Za-z0-9+/]{68}$/.test(line)) throw fail();
  const value = line.slice('ssh-ed25519 '.length);
  return (
    'SHA256:' +
    createHash('sha256').update(Buffer.from(value, 'base64')).digest('base64').replace(/=+$/, '')
  );
}
export async function allowed() {
  if (!macDesktop() && !worktreeDesktop()) return false;
  const a = await (await memory()).getSetting<AccessChoice>('access');
  return !!(a?.liveReads && a.liveWrites && !a.privateMode);
}
export async function projectBinding(chat: string) {
  const m = await memory();
  const access = await m.getSetting<AccessChoice>('access');
  const path = await m.getSetting<string>(projectKey(chat));
  const root = access && path && addable(path, access);
  if (!root || !root.ok || root.kind !== 'code') return null;
  if (
    !(
      await m.db.query(
        "select 1 from chats where id=$1 and archived_at is null and coalesce(context,'') not like 'handoff:%'",
        [chat]
      )
    ).rows.length
  )
    return null;
  const identity = checkoutIdentity(root.path);
  return identity ? digest(JSON.stringify([root.path, identity])) : null;
}

async function validate(chat: string, h: SSHHost, connecting = false) {
  if (
    !(await allowed()) ||
    h.kind !== 'ssh' ||
    !safeName(h.alias) ||
    !safeName(h.hostname) ||
    (h.user !== undefined && !safeName(h.user)) ||
    !safeFolder(h.folder) ||
    !Number.isInteger(h.port) ||
    h.port < 1 ||
    h.port > 65535 ||
    h.fingerprint !== hostKey(h.key) ||
    (h.project !== undefined && (!h.project || h.project !== (await projectBinding(chat))))
  )
    throw fail();
  const pin = await (await memory()).getSetting<string>('ssh-pin:' + hostId(h));
  if (pin !== h.fingerprint && (!connecting || pin)) throw fail();
}
export async function remoteHost(chat: string): Promise<SSHHost | null> {
  const h = await (await memory()).getSetting<SSHHost>(selectionKey(chat));
  if (!h) return null;
  await validate(chat, h);
  return h;
}
function hostId(h: Destination) {
  return digest(JSON.stringify([h.alias, h.hostname, h.port, h.user ?? '']));
}
function matches(a: SSHHost | null, b: SSHHost) {
  return a && binding(a) === binding(b) && a.fingerprint === b.fingerprint;
}
async function authorized(chat: string, h: SSHHost) {
  if (!matches(await remoteHost(chat), h)) throw fail();
}
async function ledger<T>(alias: string, open: () => Promise<T>) {
  const row = await recorded(
    {
      gate: await openGate('remote-ssh'),
      to: 'ssh:' + alias,
      tools: false,
      profile: null,
      model: null,
      bytes: 0,
      pieces: 1
    },
    async () => ({ ok: true, tokens: null, value: await open() })
  );
  if (!row.ledgerId) throw fail();
  return row.out.value;
}
type Options = {
  limit?: number;
  timeout?: number;
  input?: string;
  signal?: AbortSignal;
  temporary?: boolean;
};
type Process = ReturnType<typeof openSSH>;
export function collect(child: Process, opt: Options = {}) {
  return new Promise<{ stdout: string; stderr: string; code: number }>((resolve, reject) => {
    let size = 0;
    const out: Buffer[] = [],
      err: Buffer[] = [];
    let stopped = false;
    const stop = () => {
      if (stopped) return;
      stopped = true;
      timer.stop();
      child.kill('SIGKILL');
      reject(fail());
    };
    const timer = activeDeadline(opt.timeout ?? 15000, stop);
    for (const [stream, chunks] of [
      [child.stdout, out],
      [child.stderr, err]
    ] as const) {
      stream.on('data', (b: Buffer) => {
        size += b.length;
        if (size > (opt.limit ?? 4 * 1024 * 1024)) stop();
        else chunks.push(b);
      });
    }
    child.on('error', () => reject(fail()));
    child.once('close', (code) => {
      timer.stop();
      opt.signal?.removeEventListener('abort', stop);
      resolve({
        stdout: Buffer.concat(out).toString(),
        stderr: Buffer.concat(err).toString(),
        code: code ?? -1
      });
    });
    child.stdin.on('error', () => {});
    child.stdin.end(opt.input);
    opt.signal?.addEventListener('abort', stop, { once: true });
    if (opt.signal?.aborted) stop();
  });
}
export async function probe(d: Destination) {
  if (!(await allowed()) || !safeName(d.hostname) || !safeName(d.alias)) throw fail();
  const signal = sharingSignal();
  const scan = (program: 'ssh-keyscan' | 'git-ssh-keyscan') =>
    ledger(d.alias, async () => {
      if (signal.aborted) throw fail();
      const resp = await collect(
        openSSH(program, ['-T', '5', '-t', 'ed25519', '-p', String(d.port), d.hostname]),
        { limit: 16384, timeout: 8000, signal }
      );
      if (program === 'ssh-keyscan' && needsGitKeyscan(resp)) return null;
      if (resp.code !== 0) throw fail();
      // Some OpenSSH builds write the SSH banner to stdout as a comment.
      // Multiple addresses may repeat a key, but never choose between distinct keys.
      const names = new Set([
        d.hostname.toLowerCase(),
        '[' + d.hostname.toLowerCase() + ']:' + d.port
      ]);
      let key: string | undefined;
      for (const row of resp.stdout.split(/\r?\n/)) {
        const line = row.trim();
        if (!line || line.startsWith('#')) continue;
        const [name, kind, value, extra] = line.split(/\s+/);
        if (!names.has(name.toLowerCase()) || kind !== 'ssh-ed25519' || !value || extra)
          throw fail();
        const next = kind + ' ' + value;
        if (key && key !== next) throw fail();
        key = next;
      }
      if (!key) throw fail();
      const fingerprint = hostKey(key);
      const existing = await (await memory()).getSetting<string>('ssh-pin:' + hostId(d));
      if (existing && existing !== fingerprint)
        throw Error('Host key changed. Connection blocked.');
      return { fingerprint, key };
    });
  const native = await scan('ssh-keyscan');
  if (native) return native;
  if (signal.aborted || !(await allowed())) throw fail();
  const next = await scan('git-ssh-keyscan');
  if (!next) throw fail();
  return next;
}
// Never evaluate remote path input as a command. The terminal uses a login shell
// only after cd succeeds. Agent launches can request an empty, private directory.
export function remoteLine(folder: string, argv: string[], temporary = false) {
  if (!safeFolder(folder) || argv.some((a) => a.includes('\0'))) throw fail();
  const cmd = argv.length ? argv.map(quote).join(' ') : 'exec "${SHELL:-/bin/sh}" -l';
  if (temporary)
    return (
      'd=$(mktemp -d /tmp/uuli.XXXXXXXX) || exit 1; trap \'rmdir "$d" 2>/dev/null || :\' EXIT; cd "$d" && ' +
      cmd
    );
  const path = folder.startsWith('~/') ? '"$HOME"/' + quote(folder.slice(2)) : quote(folder);
  return 'cd ' + path + ' && ' + cmd;
}
let controlDir: Promise<string> | undefined;
const active = new Map<
  string,
  { host: SSHHost; state: 'Connected' | 'Reconnecting' | 'Offline' }
>();
export const hostStatus = (chat: string) => active.get(chat)?.state ?? 'Offline';
export function sshArgs(host: SSHHost, known: string, socket?: string) {
  return [
    '-F',
    'none',
    '-o',
    'StrictHostKeyChecking=yes',
    '-o',
    'HostKeyAlgorithms=ssh-ed25519',
    '-o',
    'VerifyHostKeyDNS=no',
    '-o',
    'CheckHostIP=no',
    '-o',
    'BatchMode=yes',
    '-o',
    'ForwardAgent=no',
    '-o',
    'ClearAllForwardings=yes',
    '-o',
    'UpdateHostKeys=no',
    '-o',
    'ConnectTimeout=8',
    '-o',
    'GlobalKnownHostsFile=none',
    '-o',
    'HostKeyAlias=' + hostId(host),
    '-o',
    'UserKnownHostsFile="' + known.replaceAll('\\', '/').replaceAll('%', '%%') + '"',
    '-o',
    'ServerAliveInterval=15',
    '-o',
    'ServerAliveCountMax=3',
    '-p',
    String(host.port),
    ...(host.user ? ['-l', host.user] : []),
    ...(socket ? ['-S', socket, '-o', 'ControlMaster=auto', '-o', 'ControlPersist=45'] : [])
  ];
}
async function args(host: SSHHost) {
  const dir = join(uuliHome(), 'ssh-hosts');
  await mkdir(dir, { recursive: true, mode: 0o700 });
  if (!(await lstat(dir)).isDirectory()) throw fail();
  const key = digest(hostId(host) + host.key);
  const known = join(dir, key);
  const line = hostId(host) + ' ' + host.key + '\n';
  try {
    await writeFile(known, line, { mode: 0o600, flag: 'wx' });
  } catch {
    if (!(await lstat(known)).isFile() || (await readFile(known, 'utf8')) !== line) throw fail();
  }
  const socket =
    process.platform === 'win32'
      ? undefined
      : join(await (controlDir ??= mkdtemp('/tmp/uuli-ssh-')), key.slice(0, 32));
  return sshArgs(host, known, socket);
}
export async function connectHost(chat: string, host: SSHHost) {
  await validate(chat, host, true);
  const response = await ledger(host.alias, async () =>
    collect(
      openSSH('ssh', [
        ...(await args(host)),
        '-T',
        host.hostname,
        remoteLine(host.folder, ['git', 'rev-parse', '--is-inside-work-tree'])
      ]),
      { signal: sharingSignal() }
    )
  );
  if (response.code || response.stdout.trim() !== 'true') throw fail();
  const m = await memory();
  await validate(chat, host, true);
  await m.setSetting('ssh-pin:' + hostId(host), host.fingerprint);
  await m.setSetting(selectionKey(chat), host);
  active.set(chat, { host, state: 'Connected' });
}
export async function disconnectHost(chat: string) {
  await (await memory()).setSetting(selectionKey(chat), null);
  active.delete(chat);
}
export async function terminalSSH(chat: string, host: SSHHost, launch: boolean) {
  const make = async () => {
    await authorized(chat, host);
    const options = await args(host);
    await authorized(chat, host);
    return {
      program: sshPath('ssh'),
      binding: binding(host)!,
      alias: host.alias,
      args: [...options, '-tt', host.hostname, remoteLine(host.folder, [])]
    };
  };
  return launch ? ledger(host.alias, make) : make();
}
export async function remoteProcess(
  chat: string,
  host: SSHHost,
  argv: string[],
  opt: Pick<Options, 'temporary' | 'signal'> = {}
) {
  if (!argv.length || opt.signal?.aborted) throw fail();
  const sharing = sharingSignal();
  const id = randomUUID();
  const started = Promise.withResolvers<Process>();
  void ledger(host.alias, async () => {
    if (!(await terminalState(id, chat, true, binding(host)))) throw fail();
    try {
      const options = await args(host);
      await authorized(chat, host);
      if (sharing.aborted || opt.signal?.aborted) throw fail();
      const proc = openSSH('ssh', [
        ...options,
        '-T',
        host.hostname,
        remoteLine(host.folder, argv, opt.temporary)
      ]);
      const entry = { host, state: 'Connected' as 'Connected' | 'Reconnecting' | 'Offline' };
      active.set(chat, entry);
      const stop = () => proc.kill('SIGKILL');
      sharing.addEventListener('abort', stop, { once: true });
      opt.signal?.addEventListener('abort', stop, { once: true });
      try {
        await new Promise<void>((resolve, reject) => {
          proc.once('error', () => {
            entry.state = 'Offline';
            reject(fail());
          });
          proc.once('close', (code) => {
            if (code === 255 || code === null) {
              entry.state = 'Offline';
              reject(fail());
            } else resolve();
          });
          // Hand off stdio now. The ledger remains in flight until this child exits.
          started.resolve(proc);
        });
      } finally {
        sharing.removeEventListener('abort', stop);
        opt.signal?.removeEventListener('abort', stop);
      }
    } finally {
      await terminalState(id, chat, false, null);
    }
  }).catch(started.reject);
  return started.promise;
}
export async function remoteCommand(
  chat: string,
  host: SSHHost,
  argv: string[],
  opt: Options = {}
) {
  return collect(await remoteProcess(chat, host, argv, opt), opt);
}
async function checkConnection(chat: string, host: SSHHost) {
  // A healthy local master can still be holding a dead network connection.
  // Check the socket first, then verify the route using the pinned key.
  if (process.platform !== 'win32') {
    await authorized(chat, host);
    const options = await args(host);
    await collect(openSSH('ssh', [...options, '-O', 'check', host.hostname]), {
      timeout: 3000,
      limit: 4096,
      signal: sharingSignal()
    });
  }
  return remoteCommand(chat, host, ['true'], { timeout: 10000, limit: 1024 });
}

export async function reconcileSSH() {
  const checks: Promise<void>[] = [];
  for (const [chat, e] of active) {
    if (e.state !== 'Connected') continue;
    e.state = 'Reconnecting';
    checks.push(
      checkConnection(chat, e.host)
        .then((result) => {
          const current = active.get(chat);
          if (current && matches(e.host, current.host))
            current.state = result.code ? 'Offline' : 'Connected';
        })
        .catch(() => {
          e.state = 'Offline';
        })
    );
  }
  await Promise.all(checks);
}
