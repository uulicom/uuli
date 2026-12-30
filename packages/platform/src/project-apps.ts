// Destinations for explicit worktree clicks. Neither app names nor project
// metadata supply executable paths, command lines, or environment variables.
import { spawn } from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';
import { isAbsolute, win32 } from 'node:path';
type Launcher = 'terminal' | 'editor';

type App = { kind: Launcher; name: string; file: string; args: (folder: string) => string[] };
const editor = (name: string, file: string): App => ({
  kind: 'editor',
  name,
  file,
  args: (folder) => [folder]
});
export function destinations(os = process.platform, env = process.env): App[] {
  if (os === 'linux')
    return [
      {
        kind: 'terminal',
        name: 'GNOME Terminal',
        file: '/usr/bin/gnome-terminal',
        args: (folder) => ['--working-directory=' + folder]
      },
      {
        kind: 'terminal',
        name: 'Ptyxis',
        file: '/usr/bin/ptyxis',
        args: (folder) => ['--new-window', '--working-directory=' + folder]
      },
      {
        kind: 'terminal',
        name: 'Konsole',
        file: '/usr/bin/konsole',
        args: (folder) => ['--workdir', folder]
      },
      editor('VS Code', '/usr/bin/code'),
      editor('VS Code', '/snap/bin/code'),
      editor('VSCodium', '/usr/bin/codium'),
      editor('Cursor', '/usr/bin/cursor')
    ];
  if (os !== 'win32') return [];
  const list: App[] = [];
  const local = env.LOCALAPPDATA;
  if (local && win32.isAbsolute(local)) {
    list.push({
      kind: 'terminal',
      name: 'Windows Terminal',
      file: win32.join(local, 'Microsoft', 'WindowsApps', 'wt.exe'),
      args: (folder) => ['-d', folder]
    });
  }
  for (const root of [env.ProgramFiles, local && win32.join(local, 'Programs')]) {
    if (!root || !win32.isAbsolute(root)) continue;
    list.push(
      editor('VS Code', win32.join(root, 'Microsoft VS Code', 'Code.exe')),
      editor('Cursor', win32.join(root, 'cursor', 'Cursor.exe'))
    );
  }
  return list;
}
function installed() {
  return destinations().filter(({ file }) => {
    try {
      accessSync(file, constants.X_OK);
      return statSync(file).isFile();
    } catch {
      return false;
    }
  });
}
export function desktopChoices() {
  const apps = installed();
  const names = (kind: Launcher) => [
    ...new Set(apps.filter((a) => a.kind === kind).map((a) => a.name))
  ];
  return { terminal: names('terminal'), editor: names('editor') };
}
export function launchEnvironment(os = process.platform, env = process.env) {
  const result: NodeJS.ProcessEnv = {};
  for (const key of [
    'HOME',
    'USER',
    'LANG',
    'DISPLAY',
    'WAYLAND_DISPLAY',
    'XAUTHORITY',
    'XDG_RUNTIME_DIR',
    'DBUS_SESSION_BUS_ADDRESS',
    'SystemRoot',
    'USERPROFILE',
    'LOCALAPPDATA',
    'APPDATA',
    'TEMP',
    'TMP',
    'ProgramFiles',
    'USERNAME'
  ]) {
    if (env[key]) result[key] = env[key];
  }
  result.PATH =
    os === 'win32'
      ? win32.join(env.SystemRoot ?? 'C:\\Windows', 'System32')
      : '/usr/local/bin:/usr/bin:/bin';
  return result;
}
export async function openProjectApp(name: string, folder: string) {
  const app = installed().find((a) => a.name === name);
  // Windows Terminal parses semicolons as command separators, even inside argv.
  if (!app || /[\r\n\0]/.test(folder) || (process.platform === 'win32' && /[;"]/.test(folder)))
    return false;
  return new Promise<boolean>((resolve) => {
    try {
      const child = spawn(app.file, app.args(folder), {
        shell: false,
        detached: true,
        stdio: 'ignore',
        cwd: process.platform === 'win32' ? win32.dirname(app.file) : '/',
        env: launchEnvironment()
      });
      child.once('error', () => resolve(false));
      child.once('spawn', () => {
        child.unref();
        resolve(true);
      });
    } catch {
      resolve(false);
    }
  });
}

// Only the native desktop executable supplied by the shell can enter the
// isolated runner. Never treat the approved script as a host executable.
export function startProjectBox(
  root: string,
  subdir: string,
  script: string,
  env: NodeJS.ProcessEnv,
  checkout?: string
) {
  const helper = process.env.UULI_PROJECT_HELPER;
  if (!helper || !isAbsolute(helper) || !['win32', 'linux'].includes(process.platform))
    throw Error('No desktop helper');
  return spawn(helper, ['--uuli-project-box', subdir, script, ...(checkout ? [checkout] : [])], {
    cwd: root,
    env,
    detached: process.platform === 'linux',
    windowsHide: true,
    stdio: 'pipe'
  });
}
export type ProjectProcess = ReturnType<typeof startProjectBox>;
