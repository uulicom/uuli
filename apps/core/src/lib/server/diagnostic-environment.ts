import { releaseInfo } from './diagnostic-release.ts';
import { statfs, readFile, unlink, lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { logsDir, run } from '@uuli/platform';
import { freemem, release, totalmem } from 'node:os';
import { record } from './diagnostics.ts';
import { events, version, type Fields } from './diagnostic-events.ts';
export function environment(): Fields<'app.start'> {
  return {
    ...releaseInfo,
    arch: process.arch === 'arm64' || process.arch === 'x64' ? process.arch : 'other',
    macOS: version.safeParse(process.env.UULI_MACOS).data ?? null,
    system: version.safeParse(release()).data ?? null,
    memoryGB: Math.round(totalmem() / 2 ** 30)
  };
}

export async function sampleResources() {
  if (process.platform === 'linux' && process.env.UULI_HOME)
    await consumeCrash(process.env.UULI_HOME, true).catch(() => {});
  try {
    const stats = await statfs(logsDir()).catch(() => null);
    const disk = stats ? (stats.bavail * stats.bsize) / 2 ** 30 : null;
    const pressure =
      process.platform === 'darwin'
        ? await run('/usr/sbin/sysctl', ['-n', 'kern.memorystatus_vm_pressure_level'], {
            timeoutMs: 2000,
            maxBuffer: 32
          })
            .then((r) => (r.ok ? r.stdout.trim() : ''))
            .catch(() => '')
        : '';
    const free = freemem() / totalmem();
    record('app.resources', {
      diskGB:
        disk === null
          ? 'unknown'
          : disk < 1
            ? 'under1'
            : disk < 5
              ? '1-5'
              : disk < 20
                ? '5-20'
                : '20+',
      pressure:
        pressure === '1'
          ? 'normal'
          : pressure === '2'
            ? 'warning'
            : pressure === '4'
              ? 'critical'
              : 'unknown',
      freeMemory: free < 0.05 ? 'under5' : free < 0.2 ? '5-20' : '20+',
      rssMB: Math.round(process.memoryUsage.rss() / 2 ** 20)
    });
  } catch {
    /* Diagnostics remain optional. */
  }
}

// The shell writes backend and renderer markers independently.
export async function consumeCrash(dir: string, renderer = false) {
  const file = join(dir, renderer ? 'telemetry-renderer.json' : 'telemetry-crash.json');
  const info = await lstat(file);
  if (!info.isFile() || info.size > 1024 || info.nlink !== 1) return;
  const raw = await readFile(file, 'utf8');
  await unlink(file);
  if (Date.now() - info.mtimeMs > 7 * 86400000) return;
  const parsed = events['app.crash'].safeParse(JSON.parse(raw));
  if (!parsed.success) return;
  const data = parsed.data;
  // Only the supervised backend carries a restart count. The shell omits
  // the previous exit code when a Unix signal stopped the backend.
  if (
    !renderer &&
    Number(process.env.UULI_RESTARTS) > 0 &&
    (data.reason === 'backend-exit' ||
      data.reason === 'backend-signal' ||
      data.reason === 'interrupted') &&
    (process.env.UULI_PREVIOUS_EXIT === undefined
      ? data.signalOrCode < 0
      : Number(process.env.UULI_PREVIOUS_EXIT) === data.signalOrCode)
  )
    data.recovery = 'restarted';
  record('app.crash', data, 'error', [], Math.floor(info.mtimeMs));
}

export function consumeNative() {
  if (process.env.UULI_HOME) void consumeCrash(process.env.UULI_HOME).catch(() => {});
  const attempt = Number(process.env.UULI_RESTARTS);
  if (attempt > 0)
    record(
      'core.restarted',
      {
        attempt,
        exitCode: process.env.UULI_PREVIOUS_EXIT ? Number(process.env.UULI_PREVIOUS_EXIT) : null
      },
      'error'
    );
  if (process.env.VITE_UULI_DESKTOP_DEV) return;
  for (const name of ['shell.panic', 'update.installFailed'] as const) {
    if (process.platform !== 'darwin' && (name === 'shell.panic' || !process.env.UULI_UPDATER))
      continue;
    const file = join(logsDir(), name + '.pending');
    void (async () => {
      const info = await lstat(file);
      if (!info.isFile() || info.size > 2048 || info.nlink !== 1) return;
      const contents = await readFile(file, 'utf8');
      await unlink(file);
      if (Date.now() - info.mtimeMs > 7 * 86400_000) return;
      const parsed = events[name].safeParse({
        ...JSON.parse(contents),
        occurredAtMs: Math.floor(info.mtimeMs)
      });
      if (parsed.success) record(name, parsed.data, 'error', []);
    })().catch(() => {});
  }
}
