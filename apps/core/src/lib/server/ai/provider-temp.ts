import { mkdtempSync, rmSync } from 'node:fs';
import { lstat, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isSandboxed } from '@uuli/platform';
import { record } from '../diagnostics.ts';

let swept = false;

// Windows can keep the working directory locked after the driver has its
// answer. Retry just the deletion in the background. Never replay the request
// or replace its result, even when the directory stays locked.
export function releaseProviderTemp(dir: string) {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    void rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).then(
      () => record('provider.cleanup', { outcome: 'recovered' }),
      () => record('provider.cleanup', { outcome: 'failed' }, 'warn')
    );
  }
}

// Older builds left no owner information. Never infer ownership from age alone.
export async function cleanProviderTemps(root: string, now = Date.now()) {
  for (const name of await readdir(root)) {
    const match = /^uuli-ai-v1_([1-9]\d{0,8})_[a-zA-Z0-9]{6}$/.exec(name);
    if (!match) continue;
    const dir = join(root, name);
    try {
      const info = await lstat(dir);
      if (
        !info.isDirectory() ||
        info.uid !== process.getuid?.() ||
        (info.mode & 0o777) !== 0o700 ||
        now - info.mtimeMs < 24 * 60 * 60 * 1000
      )
        continue;
      try {
        process.kill(Number(match[1]), 0);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ESRCH')
          await rm(dir, { recursive: true, force: true });
      }
    } catch {
      // Another process may already have removed it.
    }
  }
}

export function providerTemp() {
  const root = tmpdir();
  if (process.platform !== 'darwin' || isSandboxed()) return mkdtempSync(join(root, 'uuli-ai-'));
  if (!swept) {
    swept = true;
    void cleanProviderTemps(root).catch(() => {});
  }
  return mkdtempSync(join(root, 'uuli-ai-v1_' + process.pid + '_'));
}
