// A private marker identifies this launch even if the OS reuses its PID after a crash.
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { lstat, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { run } from '@uuli/platform';
import { record } from '../diagnostics.ts';
import { changesDir } from './journal.ts';

const ledger = () => join(changesDir(), 'preview-pids');
const digest = (s: string) => createHash('sha256').update(s).digest('hex');
const state = globalThis as typeof globalThis & {
  uuliPreviewLifetime?: { exit: AbortController; groups: Set<Promise<void>> };
};
const lifetime = (state.uuliPreviewLifetime ??= {
  exit: new AbortController(),
  groups: new Set<Promise<void>>()
});
function remove(file: string) {
  try {
    unlinkSync(file);
  } catch {
    /* Already closed or a later startup must check it. */
  }
}

// Keep a stable leader in the original worktree even when the service changes directory
// or replaces itself. The service receives its original arguments, never interpolated shell text.
const leader = (id: string) => [
  '/bin/bash',
  '--noprofile',
  '--norc',
  '-c',
  'trap : TERM INT; "$@"; exit $?',
  'uuli-preview-' + id
];

export function previewProcess(
  folder: string,
  command: string[],
  onGroup: (pid: number) => void,
  signal?: AbortSignal
) {
  const id = randomUUID();
  const argv = [...leader(id), ...command];
  const file = join(ledger(), id + '.json');
  const done = Promise.withResolvers<void>();
  const cancel = new AbortController();
  let group = 0;
  return {
    argv,
    signal: AbortSignal.any([cancel.signal, lifetime.exit.signal, ...(signal ? [signal] : [])]),
    onGroup(pid: number) {
      group = pid;
      lifetime.groups.add(done.promise);
      try {
        mkdirSync(ledger(), { recursive: true, mode: 0o700 });
        writeFileSync(
          file,
          JSON.stringify({
            pgid: pid,
            started: Date.now(),
            folder: digest(realpathSync(folder)),
            command: digest(argv.join(' ').trim())
          }),
          { mode: 0o600, flag: 'wx' }
        );
      } catch {
        cancel.abort();
      }
      onGroup(pid);
    },
    async finish() {
      if (!group) return;
      try {
        // runGrouped already terminated the group. Let any remaining sockets close before restart.
        await waitForExit(group);
        remove(file);
      } finally {
        lifetime.groups.delete(done.promise);
        done.resolve();
      }
    }
  };
}

async function waitForExit(group: number) {
  for (let i = 0; i < 25; i++) {
    try {
      process.kill(-group, 0);
    } catch {
      return true;
    }
    await delay(20);
  }
  return false;
}

export function trackDesktopBox<T>(
  startBox: (signal: AbortSignal) => Promise<T>,
  signal?: AbortSignal
) {
  const done = Promise.withResolvers<void>();
  lifetime.groups.add(done.promise);
  const stop = signal ? AbortSignal.any([signal, lifetime.exit.signal]) : lifetime.exit.signal;
  return startBox(stop).finally(() => {
    lifetime.groups.delete(done.promise);
    done.resolve();
  });
}

export async function shutdownPreviews() {
  // runGrouped starts with TERM, then escalates to KILL after its grace period.
  lifetime.exit.abort();
  await Promise.all([...lifetime.groups]);
}

type Receipt = { pgid: number; folder: string; command: string };

async function orphan(id: string, row: Receipt) {
  const pid = String(row.pgid);
  const opts = { timeoutMs: 1500, maxBuffer: 128 * 1024 };
  const cwd = await run('/usr/sbin/lsof', ['-a', '-p', pid, '-d', 'cwd', '-Fn'], opts);
  if (
    !cwd.ok ||
    !cwd.stdout
      .split('\n')
      .some((line) => line.startsWith('n') && digest(line.slice(1)) === row.folder)
  )
    return false;
  const info = await run(
    '/bin/ps',
    ['-ww', '-p', pid, '-o', 'pid=,pgid=,ppid=,uid=,command='],
    opts
  );
  const match = info.ok && /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(.+)$/.exec(info.stdout.trim());
  return (
    !!match &&
    match[1] === pid &&
    match[2] === pid &&
    match[3] === '1' &&
    Number(match[4]) === process.getuid?.() &&
    match[5].startsWith(leader(id).join(' ') + ' ') &&
    digest(match[5]) === row.command
  );
}

export async function recoverPreviewProcesses() {
  const files = await readdir(ledger()).catch(() => []);
  for (const name of files) {
    if (!/^[a-f0-9-]{36}\.json$/.test(name)) continue;
    const file = join(ledger(), name);
    try {
      const stat = await lstat(file);
      if (
        !stat.isFile() ||
        stat.uid !== process.getuid?.() ||
        stat.size > 1024 ||
        stat.mode & 0o077
      )
        continue;
      const row: Receipt = JSON.parse(await readFile(file, 'utf8'));
      if (!Number.isSafeInteger(row.pgid) || row.pgid < 2 || row.pgid === process.pid) continue;
      // Discard dead leaders cheaply. A live PID alone never authorizes a signal.
      try {
        process.kill(row.pgid, 0);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ESRCH') remove(file);
        continue;
      }
      const id = name.slice(0, -5);
      if (!(await orphan(id, row))) continue;
      let stopped = false;
      try {
        process.kill(-row.pgid, 'SIGTERM');
        stopped = await waitForExit(row.pgid);
        if (!stopped && (await orphan(id, row))) {
          process.kill(-row.pgid, 'SIGKILL');
          stopped = await waitForExit(row.pgid);
        }
        if (stopped) remove(file);
      } finally {
        record('chat.environment', { phase: 'recovery', outcome: stopped ? 'ready' : 'failed' });
      }
    } catch {
      /* Never signal a process we cannot identify. */
    }
  }
}
