// A folder label can outlive a transfer. Confirm the current origin against the scanned
// owner and the requested project before suggesting a releases page. Never contact the host.
import { lstat } from 'node:fs/promises';
import { basename, join, sep } from 'node:path';
import { memory } from '@uuli/memory';
import type { AccessChoice } from '@uuli/contract';
import { cloudOnly, run } from '@uuli/platform';
import { readHome } from '../homes.ts';
import { check, titlesOnlyAt } from '../live/scope.ts';
import { absoluteFolder } from '../folder-modes.ts';
import { readableNow } from '../folder-access.ts';

type Repo = { key: string; owner: string };
export function githubProject(origin: string) {
  const m =
    /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([a-z0-9][a-z0-9-]{0,38})\/([a-z0-9_.-]{1,104})\/?$/i.exec(
      origin.trim()
    );
  if (!m) return null;
  const name = m[2].replace(/\.git$/i, '');
  return name && name !== '.' && name !== '..' ? { owner: m[1], name } : null;
}

async function releaseFor(repo: Repo, access: AccessChoice, roots: string[], home: string) {
  const root = absoluteFolder(repo.key, home);
  if (!root || !roots.some((r) => root === r || root.startsWith(r + sep))) return null;
  const c = check(root, access);
  if (!c.ok || titlesOnlyAt(root, access) || titlesOnlyAt(c.path, access) || c.path !== root)
    return null;
  const git = join(root, '.git');
  const file = join(git, 'config');
  if (!(await lstat(git)).isDirectory()) return null;
  const info = await lstat(file);
  if (!info.isFile() || info.size > 128 * 1024 || (await cloudOnly([file])).has(file)) return null;
  // Read the local origin only, ignoring included config, inherited remotes and URL rewrites.
  const r = await run(
    'git',
    ['config', '--file', file, '--no-includes', '--get-all', 'remote.origin.url'],
    {
      timeoutMs: 1500,
      env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: home }
    }
  );
  if (!r.ok) return null;
  const project = githubProject(r.stdout);
  if (
    !project ||
    project.owner.toLowerCase() !== repo.owner.toLowerCase() ||
    project.name.toLowerCase() !== basename(root).toLowerCase()
  )
    return null;
  return 'https://github.com/' + project.owner + '/' + project.name + '/releases';
}

export async function releasePages(request: string): Promise<string[]> {
  if (!/\b(?:builds?|releases?|installer|dmg|download|github)\b/i.test(request)) return [];
  const home = readHome();
  if (!home) return [];
  const mem = await memory();
  const access = await mem.getSetting<AccessChoice>('access');
  if (!access?.sources.git || !access.folders.length) return [];
  const words = new Set(request.toLowerCase().match(/[a-z0-9_]+(?:[.-][a-z0-9_]+)*/g) ?? []);
  const repos = await mem.db.query<Repo>(`select key,facts->>'owner' as owner from nodes
 where type='item' and kind='repo' and source='git' and not hidden and key is not null
 and lower(facts->>'host')='github.com' and facts->>'owner' is not null`);
  const candidates = repos.rows.filter(({ key }) => {
    const name = basename(key).toLowerCase();
    return (
      words.has(name) &&
      !/^(?:builds?|releases?|app|github|download|repo|installer|latest|test|send|link|the|for|a)$/i.test(
        name
      )
    );
  });
  if (!candidates.length || candidates.length > 8) return [];
  const roots = (await readableNow(access.folders)).flatMap((f) => absoluteFolder(f, home) ?? []);
  const links = await Promise.all(
    candidates.map((repo) => releaseFor(repo, access, roots, home).catch(() => null))
  );
  const unique = new Map(
    links.flatMap((link) => (link ? [[link.toLowerCase(), link] as const] : []))
  );
  const named = new Set(request.toLowerCase().match(/[a-z0-9-]+\/[a-z0-9_.-]+/g) ?? []);
  const exact = [...unique.values()].filter((link) =>
    named.has(link.split('/').slice(3, 5).join('/').toLowerCase())
  );
  return exact.length ? exact : [...unique.values()];
}
