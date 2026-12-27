import { open, lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { tailscaleStatus } from '@uuli/platform';
import { readHome } from '../homes.ts';
import type { Destination } from './types.ts';
export const safeName = (v: string) =>
  typeof v === 'string' && /^[a-z0-9][a-z0-9_.-]{0,199}$/i.test(v);
// Only literal aliases and endpoint fields. Ignore Match, Include, wildcards, proxies,
// command substitutions and all other directives. No ssh -G, which runs Match exec.
export function parseAliases(raw: string): Destination[] {
  const out = new Map<string, Destination>();
  let current: Destination[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const [field, ...args] = line
      .split('#')[0]
      .trim()
      .replace(/^([a-z]+)\s*=\s*/i, '$1 ')
      .split(/\s+/);
    const key = field.toLowerCase();
    if (key === 'match') {
      current = [];
      continue;
    }
    if (key === 'host') {
      current = [];
      for (const alias of args) {
        if (!safeName(alias) || out.has(alias) || out.size >= 128) continue;
        const next = { alias, hostname: alias, port: 22 };
        current.push(next);
        out.set(alias, next);
      }
      continue;
    }
    if (args.length !== 1) continue;
    const v = args[0];
    for (const item of current) {
      if (key === 'hostname' && safeName(v)) item.hostname = v;
      if (key === 'user' && safeName(v)) item.user = v;
      if (key === 'port' && /^\d{1,5}$/.test(v) && +v >= 1 && +v <= 65535) item.port = +v;
    }
  }
  return [...out.values()];
}
export function parsePeers(raw: string): Destination[] {
  try {
    const status = JSON.parse(raw);
    if (status.BackendState !== 'Running') return [];
    return Object.values(status.Peer as Record<string, { DNSName: string }>)
      .slice(0, 128)
      .flatMap((p) => {
        const hostname = p.DNSName?.replace(/\.$/, '');
        return safeName(hostname) && hostname.endsWith('.ts.net')
          ? [{ alias: hostname, hostname, port: 22 }]
          : [];
      });
  } catch {
    return [];
  }
}
export async function discover(ssh: boolean, tailscale: boolean) {
  const out: Destination[] = [];
  const home = readHome();
  if (ssh && home) {
    const path = join(home, '.ssh', 'config');
    const file = await lstat(path).catch(() => null);
    const f =
      file?.isFile() && file.size <= 512 * 1024 ? await open(path, 'r').catch(() => null) : null;
    if (f)
      try {
        const stats = await f.stat();
        if (stats.isFile() && stats.size <= 512 * 1024)
          out.push(...parseAliases(await f.readFile('utf8')));
      } finally {
        await f.close();
      }
  }
  if (tailscale) out.push(...parsePeers(await tailscaleStatus()));
  return out;
}
