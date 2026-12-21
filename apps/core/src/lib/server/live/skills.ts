import { constants } from 'node:fs';
import { open, readdir, readlink, realpath } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parse } from 'smol-toml';
import { credentialName, defaultProfileDir, looksSecret } from '@uuli/funnel';
import { ownProfileDir } from '../agent-env.ts';
import { expand, titlesOnlyAt } from './scope.ts';
import { said, withoutSecrets, type LiveRead } from './lines.ts';
import type { LiveTurn } from './turn.ts';
import { z } from 'zod';

const namePattern = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/;
export const skillArgs = {
  name: z
    .string()
    .regex(namePattern)
    .describe('Skill folder name, without a slash or dollar sign.'),
  file: z
    .string()
    .max(180)
    .regex(/^(references|docs)\/([a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+\.md$/)
    .optional()
    .describe('Optional Markdown reference named in this skill. Omit to read SKILL.md.')
};

const missing = () => ({
  ...said('This skill is unavailable in the selected profile.'),
  failed: true as const
});

// Only plain files below a trusted root. Never load a hook, run a script or expand commands.
export async function plain(path: string, max: number, executable = false) {
  if ((await realpath(path)) !== path) return;
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await handle.stat();
    if (
      !info.isFile() ||
      info.nlink !== 1 ||
      (executable && !(info.mode & 0o100)) ||
      info.size > max ||
      info.mode & 0o022 ||
      info.uid !== process.getuid?.() ||
      (await realpath(path)) !== path
    )
      return;
    const bytes = Buffer.alloc(max + 1);
    const { bytesRead } = await handle.read(bytes);
    if (bytesRead > max || bytesRead !== info.size || bytes.subarray(0, bytesRead).includes(0))
      return;
    return bytes.toString('utf8', 0, bytesRead);
  } finally {
    await handle.close();
  }
}

async function disabled(profile: string) {
  const paths = new Set<string>();
  try {
    const config = await plain(join(profile, 'config.toml'), 1_000_000);
    if (config === undefined) return null;
    const skills = parse(config).skills as
      { config?: { path?: string; enabled?: boolean }[] } | undefined;
    for (const entry of skills?.config ?? []) {
      if (entry.enabled === false && entry.path) paths.add(resolve(profile, entry.path));
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return null;
  }
  return paths;
}

function locations(turn: LiveTurn, root: string) {
  const { agent } = turn;
  const profile = agent.profileDir ? resolve(agent.profileDir) : defaultProfileDir(root, agent.cli);
  const roots = [join(profile, 'skills')];
  if (agent.cli === 'codex') roots.push(join(root, '.agents', 'skills'));
  return { profile, roots };
}

// A provider can ask by path instead of by name. Recognize only the same roots
// and Markdown files the dedicated tools allow. Never relax the general path check.
export function skillPath(turn: LiveTurn, home: string, path: string) {
  if (path.split('/').includes('..')) return;
  const full = resolve(expand(path, home));
  for (const root of locations(turn, home).roots) {
    if (full === root) return { root };
    if (!full.startsWith(root + '/')) continue;
    const [name, ...rest] = full.slice(root.length + 1).split('/');
    const file = rest.join('/');
    if (!name || !file) return;
    const parsed = z
      .object(skillArgs)
      .safeParse({ name, file: file === 'SKILL.md' ? undefined : file });
    if (parsed.success) return { root, input: parsed.data };
  }
}

export type SkillSource = { folder: string; body: string; root: string };
export async function readSkills(
  turn: LiveTurn,
  home: string,
  input?: { name: string; file?: string },
  onlyRoot?: string,
  opened?: (source: SkillSource) => void
): Promise<LiveRead> {
  const { agent, access } = turn;
  if (agent.cli !== 'claude' && agent.cli !== 'codex') return missing();
  if (input && !z.object(skillArgs).strict().safeParse(input).success) return missing();
  const root = await realpath(home);
  const { profile, roots } = locations(turn, root);
  if (!ownProfileDir(profile, root) || (await realpath(profile)) !== profile) return missing();
  const off = agent.cli === 'codex' ? await disabled(profile) : new Set<string>();
  if (!off) return missing();
  const names = new Set<string>();
  const lines: LiveRead['lines'] = [];
  for (const dir of roots) {
    if (onlyRoot && dir !== onlyRoot) continue;
    if (!ownProfileDir(dir, root) || (await realpath(dir)) !== dir || titlesOnlyAt(dir, access))
      continue;
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const name = entry.name;
      if (
        (!entry.isDirectory() && !entry.isSymbolicLink()) ||
        !namePattern.test(name) ||
        names.has(name) ||
        (input && name !== input.name) ||
        looksSecret(name)
      )
        continue;
      names.add(name);
      const installed = join(dir, name);
      let folder = installed;
      if (entry.isSymbolicLink()) {
        // A profile can link an individual skill from the provider's default
        // folder. Read the verified destination directly, never through the link.
        const target = await readlink(installed).catch(() => null);
        if (!target) continue;
        const shared = join(defaultProfileDir(root, agent.cli), 'skills');
        const destination = resolve(dir, target);
        if (
          destination !== join(shared, name) ||
          !ownProfileDir(shared, root) ||
          (await realpath(installed).catch(() => null)) !== destination ||
          off.has(installed) ||
          off.has(join(installed, 'SKILL.md')) ||
          titlesOnlyAt(join(installed, 'SKILL.md'), access) ||
          titlesOnlyAt(join(installed, input?.file ?? 'SKILL.md'), access)
        )
          continue;
        folder = destination;
      }
      const main = join(folder, 'SKILL.md');
      if (
        off.has(main) ||
        off.has(folder) ||
        !ownProfileDir(folder, root) ||
        titlesOnlyAt(main, access)
      )
        continue;
      const file = input?.file ?? 'SKILL.md';
      const path = join(folder, file);
      if (titlesOnlyAt(path, access) || credentialName(file.split('/').at(-1)!)) continue;
      const body = await plain(main, 256_000).catch(() => undefined);
      if (!body?.trim()) continue;
      const meta = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(body)?.[1] ?? '';
      if (
        /^disable-model-invocation:\s*true\b/im.test(meta) &&
        !turn.typed.split(/\s+/).some((t) => t === '/' + name || t === '$' + name)
      )
        continue;
      const label = input ? 'Skill ' + name + ' / ' + file : 'Installed skill';
      let words = name;
      if (input) {
        const doc = file === 'SKILL.md' ? body : await plain(path, 256_000).catch(() => undefined);
        if (!doc?.trim()) return missing();
        words = doc;
        if (file === 'SKILL.md') opened?.({ folder, body, root: dir });
      } else {
        const desc = /^description:[ \t]*(.+)$/im.exec(meta)?.[1]?.trim();
        if (desc) words += ' · ' + desc.slice(0, 220);
      }
      const checked = withoutSecrets(words.split(/\r?\n/));
      lines.push({
        cite: `file:skill/${name}/${file}`,
        label,
        text: '',
        passage: { head: label, passage: checked.lines.join('\n'), mine: false, file: true }
      });
    }
  }
  if (!lines.length)
    return input ? missing() : said('No available local skills were found for this profile.');
  return {
    heading: input ? 'User-approved skill reference' : 'Available local skills',
    lines,
    notes: []
  };
}
