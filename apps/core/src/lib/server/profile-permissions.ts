import { constants, type Stats } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { detectAgents } from '@uuli/funnel';
import { ownProfileDir } from './agent-env.ts';

// Only offer a fix for a direct, user-owned profile with group write.
// Never change world-writable, shared (setgid), linked or foreign directories.
function revision(st: Stats) {
  if (
    !st.isDirectory() ||
    st.uid !== process.getuid?.() ||
    (st.mode & 0o7022) !== 0o020 ||
    (st.mode & 0o700) !== 0o700
  )
    return;
  return [st.dev, st.ino, st.ctimeMs, st.mode].join(':');
}

export async function profileIssue(home: string, dir: string) {
  const parent = dirname(dir);
  try {
    if (process.platform === 'win32' || (parent !== home && parent !== join(home, '.gemini')))
      return {};
    if (
      !ownProfileDir(home, home) ||
      !(await lstat(parent)).isDirectory() ||
      !ownProfileDir(parent, home)
    )
      return {};
    return { revision: revision(await lstat(dir)) };
  } catch {
    return {};
  }
}

// The posted path must still belong to the detected provider. Compare the
// opened directory with the one shown to the user before changing that fd.
export async function repairProfile(home: string, cli: unknown, dir: unknown, expected: unknown) {
  if (typeof dir !== 'string' || typeof expected !== 'string' || !expected) return false;
  const agents = await detectAgents({ home, foldersOnly: true });
  if (!agents.some((a) => a.cli === cli && a.path && a.profiles.some((p) => p.dir === dir)))
    return false;
  if ((await profileIssue(home, dir)).revision !== expected) return false;
  const handle = await open(dir, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    const before = await handle.stat();
    if (revision(before) !== expected) return false;
    await handle.chmod(before.mode & 0o757);
    const after = await lstat(dir);
    return after.dev === before.dev && after.ino === before.ino && ownProfileDir(dir, home);
  } finally {
    await handle.close();
  }
}
