// Claude Desktop installs its own CLI outside PATH. Only consider its versioned
// runtimes. The top-level Claude.exe starts a GUI, even with CLI arguments.
import { lstatSync, readdirSync, realpathSync } from 'node:fs';
import { join, win32 } from 'node:path';
import { isSandboxed } from './sandbox.ts';

const family = 'Claude_pzs8sxrjxfjjc';
const versionName = /^\d{1,6}\.\d{1,6}\.\d{1,6}$/;
const buildName = /^[a-f0-9]{12}$/i;

function directories(parent: string, match: RegExp) {
  try {
    // Don't follow a junction out of the application's data folder.
    if (realpathSync.native(parent).toLowerCase() !== parent.toLowerCase()) return [];
    return readdirSync(parent, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && match.test(entry.name))
      .map((entry) => entry.name);
  } catch {
    return [];
  }
}

function executable(dir: string) {
  const file = join(dir, 'claude.exe');
  try {
    const stat = lstatSync(file);
    if (
      stat.isFile() &&
      stat.size > 0 &&
      realpathSync.native(file).toLowerCase() === file.toLowerCase()
    )
      return file;
  } catch {
    // An update may be incomplete or in the middle of removing this version.
  }
}

export function desktopRuntime(local?: string, roaming?: string): string | null {
  const roots = [
    local && join(local, 'Claude-Data', family.toLowerCase(), 'claude-code'),
    local && join(local, 'Packages', family, 'LocalCache', 'Roaming', 'Claude', 'claude-code'),
    roaming && join(roaming, 'Claude', 'claude-code')
  ].filter((root): root is string => !!root);
  const versions = roots.flatMap((root) =>
    directories(root, versionName).map((name) => ({ name, dir: join(root, name) }))
  );
  versions.sort((a, b) => b.name.localeCompare(a.name, 'en', { numeric: true }));
  for (const { dir } of versions) {
    const direct = executable(dir);
    if (direct) return direct;
    for (const build of directories(dir, buildName).sort()) {
      const file = executable(join(dir, build));
      if (file) return file;
    }
  }
  return null;
}

export function windowsDesktopClaude(
  dirs: readonly string[],
  env: NodeJS.ProcessEnv = process.env
): string | null {
  if (isSandboxed(env)) return null;
  const { USERPROFILE: home, LOCALAPPDATA, APPDATA } = env;
  if (!home || !/^[a-z]:\\/i.test(home)) return null;
  // Only fall back for the user's normal tool search. A restricted PATH stays restricted.
  const standard = win32.join(home, '.claude', 'local').toLowerCase();
  if (!dirs.some((dir) => dir.toLowerCase() === standard)) return null;
  const local = LOCALAPPDATA || win32.join(home, 'AppData', 'Local');
  const roaming = APPDATA || win32.join(home, 'AppData', 'Roaming');
  const drivePath = (dir: string) => (/^[a-z]:\\/i.test(dir) ? dir : undefined);
  return desktopRuntime(drivePath(local), drivePath(roaming));
}
