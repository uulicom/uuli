import { PackageFailure } from './package-failure.ts';
import { createHash } from 'node:crypto';
import { join, dirname } from 'node:path';
import {
  mkdirSync,
  writeFileSync,
  openSync,
  fstatSync,
  closeSync,
  constants,
  readFileSync
} from 'node:fs';
import { download, packageRegistry } from '../ai/credential-request.ts';
import { grantFor } from './credential-use.ts';
import { recheckSession } from './session.ts';
import type { LiveTurn } from './turn.ts';

export function privatePackages(cwd: string) {
  let fd;
  try {
    fd = openSync(
      join(cwd, 'package-lock.json'),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
    );
    const info = fstatSync(fd);
    if (!info.isFile() || info.size > 32 * 1024 * 1024) return [];
    const entries = JSON.parse(readFileSync(fd, 'utf8')).packages ?? {};
    const locked = new Map<string, string>();
    for (const item of Object.values(entries) as { resolved?: string; integrity?: string }[]) {
      if (
        typeof item?.resolved === 'string' &&
        packageRegistry(item.resolved) &&
        typeof item.integrity === 'string' &&
        /^sha512-[\w+/]{86}==$/.test(item.integrity)
      )
        locked.set(item.integrity, item.resolved);
    }
    return [...locked];
  } catch {
    return [];
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

// npm reads locked tarballs by integrity. Populate only its disposable, per-command cache.
export function cachePackage(cache: string, integrity: string, data: Buffer) {
  const digest = createHash('sha512').update(data).digest();
  if ('sha512-' + digest.toString('base64') !== integrity) throw new PackageFailure('integrity');
  const hex = digest.toString('hex');
  const file = join(
    cache,
    '_cacache',
    'content-v2',
    'sha512',
    hex.slice(0, 2),
    hex.slice(2, 4),
    hex.slice(4)
  );
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, data, { mode: 0o600, flag: 'wx' });
}
export async function packageCache(turn: LiveTurn, cwd: string) {
  const w = turn.write;
  const session = w?.session;
  if (!session || !w?.credentialSignal) return;
  const groups = new Map<string, [string, string][]>();
  const locked = privatePackages(cwd);
  for (const [hash, url] of locked) {
    const registry = packageRegistry(url)!;
    if (registry === 'https://registry.npmjs.org/' || registry === 'https://registry.yarnpkg.com/')
      continue;
    const entries = groups.get(registry) ?? [];
    entries.push([hash, url]);
    groups.set(registry, entries);
  }
  if (!groups.size) return;
  if (groups.size > 8 || [...groups.values()].flat().length > 40) return false;
  const signal = w.credentialSignal;
  const approved: { grant: import('./credential-use.ts').Grant; entries: [string, string][] }[] =
    [];
  for (const [registry, entries] of groups) {
    const grant = await grantFor(
      turn,
      'npm',
      'Download ' +
        entries.length +
        ' locked ' +
        (entries.length === 1 ? 'package' : 'packages') +
        ' for this install.',
      registry
    );
    if (!grant) return false;
    approved.push({ grant, entries });
  }
  return async (cache: string) => {
    let bytes = 0;
    for (const { grant, entries } of approved)
      for (const [integrity, url] of entries) {
        const live = recheckSession(w.chat, session);
        if (live?.id !== session.id || !live.fetchesFine || !live.commandsFine)
          throw new PackageFailure('access');
        const data = await download(grant, 'package', signal, url, integrity);
        bytes += data.length;
        if (bytes > 128 * 1024 * 1024) throw new PackageFailure('size');
        cachePackage(cache, integrity, data);
      }
  };
}
