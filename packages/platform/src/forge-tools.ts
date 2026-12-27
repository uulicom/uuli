// Code review runs outside the project sandbox. Never search PATH, a workspace,
// a user's shim directory, app aliases or a shell for a signed-in program.
import { accessSync, constants, realpathSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { win32 } from 'node:path';
import { os, type Os } from './os.ts';

export type ForgeTool = 'git' | 'gh' | 'glab' | 'az';

function windowsRoot(env: NodeJS.ProcessEnv) {
  const root = env.SystemRoot;
  if (!root || !/^[a-z]:\\Windows$/i.test(root)) throw Error('Unknown Windows directory');
  return root;
}

function trusted(file: string, system: Os) {
  try {
    const target = realpathSync.native(file);
    if (system === 'win32') {
      if (target.toLowerCase() !== file.toLowerCase()) return false;
    } else if (!target.startsWith('/usr/') && !target.startsWith('/opt/')) return false;
    accessSync(file, constants.X_OK);
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

export function forgeProgram(
  tool: ForgeTool,
  system = os,
  env = process.env,
  installed = trusted
): { file: string; prefix: string[] } | undefined {
  if (!['git', 'gh', 'glab', 'az'].includes(tool)) return;
  if (system !== 'win32') {
    const dirs =
      tool === 'git'
        ? ['/usr/bin']
        : system === 'darwin'
          ? ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin']
          : ['/usr/bin', '/usr/local/bin'];
    const file = dirs.map((dir) => dir + '/' + tool).find((p) => installed(p, system));
    return file ? { file, prefix: [] } : undefined;
  }
  const root = win32.dirname(windowsRoot(env));
  for (const folder of ['Program Files', 'Program Files (x86)']) {
    const base = win32.join(root, folder);
    if (tool === 'az') {
      // The MSI's az.cmd forwards through cmd.exe. Invoke its own isolated
      // interpreter directly so a title or JSON body always remains one argument.
      const cli = win32.join(base, 'Microsoft SDKs', 'Azure', 'CLI2');
      const file = win32.join(cli, 'python.exe');
      if (installed(file, system) && installed(win32.join(cli, 'wbin', 'az.cmd'), system))
        return { file, prefix: ['-IBm', 'azure.cli'] };
    } else {
      const names = {
        git: ['Git/cmd/git.exe'],
        gh: ['GitHub CLI/gh.exe'],
        glab: ['glab/glab.exe', 'glab/bin/glab.exe', 'GitLab CLI/glab.exe']
      };
      const file = names[tool]
        .map((name) => win32.join(base, name))
        .find((p) => installed(p, system));
      if (file) return { file, prefix: [] };
    }
  }
}

// Supply only the operating system's login directories and runtime dependencies.
// CLI sign-ins are local. Do not inherit token, proxy or Git configuration overrides.
export function forgeEnvironment(system = os, env = process.env) {
  const home = homedir();
  const temp = tmpdir();
  if (system === 'win32') {
    const root = windowsRoot(env);
    const cwd = win32.join(root, 'System32');
    return {
      cwd,
      env: {
        SystemRoot: root,
        WINDIR: root,
        PATH: cwd + ';' + root,
        USERPROFILE: home,
        HOME: home,
        TEMP: temp,
        TMP: temp,
        APPDATA: env.APPDATA,
        LOCALAPPDATA: env.LOCALAPPDATA
      } as NodeJS.ProcessEnv
    };
  }
  return {
    cwd: '/',
    env: {
      HOME: home,
      TMPDIR: temp,
      USER: env.USER,
      LOGNAME: env.LOGNAME,
      LANG: 'en_US.UTF-8',
      TERM: 'dumb',
      PATH:
        '/usr/bin:/bin:/usr/sbin:/sbin:/usr/local/bin' +
        (system === 'darwin' ? ':/opt/homebrew/bin' : ''),
      ...(system === 'linux'
        ? {
            DBUS_SESSION_BUS_ADDRESS: env.DBUS_SESSION_BUS_ADDRESS,
            XDG_RUNTIME_DIR: env.XDG_RUNTIME_DIR,
            XDG_CONFIG_HOME: env.XDG_CONFIG_HOME
          }
        : {})
    } as NodeJS.ProcessEnv
  };
}
