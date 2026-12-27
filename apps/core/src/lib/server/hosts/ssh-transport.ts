import { createHash } from 'node:crypto';
import { mkdir, writeFile, readFile, mkdtemp } from 'node:fs/promises';
import { join } from 'node:path';
import type { AccessChoice } from '@uuli/contract';
import { memory, uuliHome } from '@uuli/memory';
import { openSSH, sshPath } from '@uuli/platform';
import { openGate } from '../gate/index.ts';
import { recorded } from '../ai/ledger.ts';
import { macDesktop, worktreeDesktop } from '../homes.ts';
import { safeName } from './ssh-discovery.ts';
import type { Destination, SSHHost } from './types.ts';

const digest = (text: string) => createHash('sha256').update(text).digest('hex');
const quote = (word: string) => "'" + word.replaceAll("'", "'\\''") + "'";
const fail = () => Error('Check the project host, sign-in and verified host key.');
import { selectionKey, binding } from './selection.ts';
export { selectionKey };
export const safeFolder = (s: string) =>
  /^~?\//.test(s) && !/[\x00-\x1f\x7f]/.test(s) && s.length <= 1024;
export function hostKey(line: string) {
  const [kind, value] = line.split(' ');
  if (kind !== 'ssh-ed25519' || !/^[A-Za-z0-9+/]{60,100}={0,2}$/.test(value)) throw fail();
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
export async function remoteHost(chat: string): Promise<SSHHost | null> {
  const h = await (await memory()).getSetting<SSHHost>(selectionKey(chat));
  if (!h) return null;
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
    h.fingerprint !== hostKey(h.key)
  )
    throw fail();
  return h;
}
function hostId(h: Destination) {
  return digest(JSON.stringify([h.alias, h.hostname, h.port, h.user ?? '']));
}
function matches(a: SSHHost | null, b: SSHHost) {
  return a && hostId(a) === hostId(b) && a.folder === b.folder && a.key === b.key;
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
    const stop = () => {
      child.kill('SIGKILL');
      reject(fail());
    };
    const timer = setTimeout(stop, opt.timeout ?? 15000);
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
      clearTimeout(timer);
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
  return ledger(d.alias, async () => {
    const resp = await collect(
      openSSH('ssh-keyscan', ['-T', '5', '-t', 'ed25519', '-p', String(d.port), d.hostname]),
      { limit: 16384, timeout: 8000 }
    );
    const key = resp.stdout.trim().split(/\s+/).slice(1, 3).join(' ');
    const fingerprint = hostKey(key);
    const existing = await (await memory()).getSetting<string>('ssh-pin:' + hostId(d));
    if (existing && existing !== fingerprint) throw Error('Host key changed. Connection blocked.');
    return { fingerprint, key };
  });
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
  const key = digest(hostId(host) + host.key);
  const known = join(dir, key);
  const line = hostId(host) + ' ' + host.key + '\n';
  try {
    await writeFile(known, line, { mode: 0o600, flag: 'wx' });
  } catch {
    if ((await readFile(known, 'utf8')) !== line) throw fail();
  }
  const socket =
    process.platform === 'win32'
      ? undefined
      : join(await (controlDir ??= mkdtemp('/tmp/uuli-ssh-')), key.slice(0, 32));
  return sshArgs(host, known, socket);
}
export async function connectHost(chat: string, host: SSHHost) {
  if (!(await allowed())) throw fail();
  const response = await ledger(host.alias, async () =>
    collect(
      openSSH('ssh', [
        ...(await args(host)),
        '-T',
        host.hostname,
        remoteLine(host.folder, ['git', 'rev-parse', '--is-inside-work-tree'])
      ])
    )
  );
  if (response.code || response.stdout.trim() !== 'true') throw fail();
  const m = await memory();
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
  opt: Pick<Options, 'temporary'> = {}
) {
  if (!argv.length) throw fail();
  const started = Promise.withResolvers<Process>();
  void ledger(host.alias, async () => {
    const options = await args(host);
    await authorized(chat, host);
    const proc = openSSH('ssh', [
      ...options,
      '-T',
      host.hostname,
      remoteLine(host.folder, argv, opt.temporary)
    ]);
    const entry = { host, state: 'Connected' as 'Connected' | 'Reconnecting' | 'Offline' };
    active.set(chat, entry);
    await new Promise<void>((resolve, reject) => {
      proc.once('error', () => {
        entry.state = 'Offline';
        reject(fail());
      });
      proc.once('close', (code) => {
        if (code === 255) {
          entry.state = 'Offline';
          reject(fail());
        } else resolve();
      });
      // Hand off stdio now. The ledger remains in flight until this child exits.
      started.resolve(proc);
    });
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
export function reconcileSSH() {
  for (const [chat, e] of active) {
    if (e.state !== 'Connected') continue;
    e.state = 'Reconnecting';
    void remoteCommand(chat, e.host, ['true'], { timeout: 10000, limit: 1024 })
      .then((result) => {
        const current = active.get(chat);
        if (current && matches(e.host, current.host))
          current.state = result.code ? 'Offline' : 'Connected';
      })
      .catch(() => {
        e.state = 'Offline';
      });
  }
}
