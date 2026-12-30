import { realpathSync, existsSync, lstatSync, mkdirSync, mkdtempSync, symlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, sep } from 'node:path';
import { linuxAcpBridgeLauncher, linuxAcpLauncher } from '../claude-linux.ts';
import { isolatedWindowsProgram } from './windows.ts';
import { isWindowsBridge, type AnyAcpBridge } from './stdio-bridge.ts';
import { checkedMuse, museHome } from './muse.ts';
import { presetLoginPaths, presetRefreshPaths } from './presets.ts';
import { AcpBinaryChangedError, macKiro, programChanged, type AcpLaunch } from './registry.ts';

function verifiedRefreshFile(file: string, modeMask = 0o022) {
  const info = lstatSync(file, { throwIfNoEntry: false });
  return !!(
    info &&
    info.isFile() &&
    info.uid === process.getuid?.() &&
    info.nlink === 1 &&
    (info.mode & modeMask) === 0 &&
    realpathSync(file) === file
  );
}

// Launch from scratch, never a repository. Only session/new receives the verified
// worktree. The provider gets no Uuli key, developer env or other AI's API tokens.
export function acpLaunch(
  program: AcpLaunch,
  cwd: string,
  env: NodeJS.ProcessEnv,
  bridge?: AnyAcpBridge
) {
  if (programChanged(program)) throw new AcpBinaryChangedError('Test this agent again.');
  const { binary, args } = program;
  const muse = checkedMuse(program);
  const kiro = macKiro(program);
  if (process.platform === 'win32') {
    if (!isWindowsBridge(bridge) || program.pins.length !== 1)
      throw Error('ACP requires an isolated launcher.');
    return isolatedWindowsProgram(bridge, binary, args, program.pins[0].hash, env);
  }
  const posixBridge =
    bridge && !isWindowsBridge(bridge) && bridge.helperExec && bridge.helperScript
      ? { exec: bridge.helperExec, script: bridge.helperScript, socketDir: bridge.socketDir }
      : undefined;
  const home = realpathSync(homedir());
  const scratch = realpathSync(cwd);
  const reads = program.pins.map((p) => p.path);
  for (const path of presetLoginPaths(program.preset, process.platform)) {
    const file = join(home, path);
    if (existsSync(file) && realpathSync(file) === file) reads.push(file);
  }
  // Allow verified presets to persist OAuth token refreshes in their own
  // canonical, user-owned credential file without exposing surrounding config.
  const refreshSpecs =
    program.preset === 'kiro-cli' && process.platform === 'darwin' && !kiro
      ? []
      : presetRefreshPaths(program.preset, process.platform);
  const refreshFiles: { file: string; siblingPattern?: string }[] = [];
  for (const spec of refreshSpecs) {
    if (muse || kiro) continue;
    const file = join(home, spec.path);
    if (verifiedRefreshFile(file)) refreshFiles.push({ file, siblingPattern: spec.siblingPattern });
  }
  let target = binary;
  const prefix = [...args];
  if (/\.[cm]?js$/.test(binary)) {
    // Use Core's own runtime, never the first executable named node on PATH.
    target = realpathSync(process.execPath);
    prefix.unshift(binary);
  }
  for (const script of program.pins) {
    const parts = script.path.split(sep);
    const i = parts.lastIndexOf('node_modules');
    if (i > 0 && parts[i + 1] && /\.[cm]?js$/.test(script.path)) {
      reads.push(parts.slice(0, i + (parts[i + 1].startsWith('@') ? 3 : 2)).join(sep));
    }
  }
  env.TMPDIR = scratch;
  env.XDG_CACHE_HOME = scratch;
  const auth = muse ? museHome(home, scratch, env) : undefined;
  if (process.platform === 'linux') {
    const writeFiles = [...refreshFiles.map((r) => r.file), ...(auth ? [auth] : [])];
    if (posixBridge) {
      reads.push(posixBridge.script);
      return {
        file: '/usr/bin/python3',
        prefix: [
          '-IS',
          '-c',
          linuxAcpBridgeLauncher,
          target,
          JSON.stringify({
            reads,
            execs: [posixBridge.exec],
            writes: posixBridge.socketDir ? [posixBridge.socketDir] : [],
            writeFiles
          }),
          ...prefix
        ]
      };
    }
    return {
      file: '/usr/bin/python3',
      prefix: [
        '-IS',
        '-c',
        linuxAcpLauncher,
        target,
        JSON.stringify(writeFiles.length ? { reads, writeFiles } : reads),
        ...prefix
      ]
    };
  }
  if (process.platform !== 'darwin') throw Error('Unsupported platform');
  const constraints = [
    '(version 1)',
    '(allow default)',
    '(deny process-exec file-write*)',
    '(deny file-read* (subpath "/Users") (subpath "/Volumes") (subpath "/private/tmp") (subpath "/private/var/folders") (subpath (param "HOME")))',
    '(allow file-read-metadata (subpath (param "HOME")) (subpath "/private/var/folders") (subpath "/private/tmp"))',
    '(allow process-exec file-read* (literal (param "PROGRAM")))',
    '(allow file-write* file-read* (subpath (param "PRIVATE")) (literal "/dev/null"))'
  ];
  const params = ['-D', 'PROGRAM=' + target, '-D', 'HOME=' + home, '-D', 'PRIVATE=' + scratch];
  const allowRefresh = (key: string, dirKey: string, file: string, siblingPattern?: string) => {
    params.push('-D', key + '=' + file);
    constraints.push(`(allow file-read* file-write* (literal (param "${key}")))`);
    if (siblingPattern) {
      params.push('-D', dirKey + '=' + dirname(file));
      constraints.push(
        `(allow file-read* file-write* (require-all (subpath (param "${dirKey}")) (regex #"${siblingPattern}")))`
      );
    }
  };
  if (posixBridge) {
    params.push(
      '-D',
      'BRIDGE_NODE=' + posixBridge.exec,
      '-D',
      'BRIDGE_SCRIPT=' + posixBridge.script
    );
    const meta = new Set<string>(['/Users']);
    for (const targetPath of [posixBridge.exec, posixBridge.script]) {
      let dir = dirname(targetPath);
      while (dir && dir !== '/' && dir !== '.') {
        meta.add(dir);
        const next = dirname(dir);
        if (next === dir) break;
        dir = next;
      }
    }
    let metaIndex = 0;
    for (const dir of meta) {
      const key = 'BRIDGE_META' + metaIndex++;
      params.push('-D', key + '=' + dir);
      constraints.push(`(allow file-read-metadata (literal (param "${key}")))`);
    }
    constraints.push(
      '(allow process-exec file-read* (literal (param "BRIDGE_NODE")))',
      '(allow file-read* (literal (param "BRIDGE_SCRIPT")))'
    );
    if (posixBridge.socketDir) {
      params.push('-D', 'BRIDGE_SOCK=' + posixBridge.socketDir);
      constraints.push('(allow file-write* file-read* (subpath (param "BRIDGE_SOCK")))');
    }
  }
  if (auth) {
    const musePattern = refreshSpecs[0]?.siblingPattern;
    allowRefresh('MUSE_AUTH', 'MUSE_AUTH_DIR', auth, musePattern);
  }
  if (kiro) {
    // Kiro needs writable settings. Use a fresh home and link only the user's
    // single database. Never copy credentials into the scratch area.
    const data = 'Library/Application Support/kiro-cli';
    const db = join(home, data, 'data.sqlite3');
    if (!verifiedRefreshFile(db)) throw Error('Unavailable Kiro login.');
    const temporary = mkdtempSync(join(scratch, 'kiro-'));
    mkdirSync(join(temporary, data), { recursive: true, mode: 0o700 });
    symlinkSync(db, join(temporary, data, 'data.sqlite3'));
    env.HOME = temporary;
    env.KIRO_HOME = join(temporary, '.kiro');
    // SQLite checks the parent before following the link.
    constraints.push('(allow file-read-metadata (literal "/Users"))');
    allowRefresh('KIRO_DB', 'KIRO_DB_DIR', db, refreshSpecs[0]?.siblingPattern);
  }
  for (const [i, entry] of refreshFiles.entries()) {
    allowRefresh('REFRESH' + i, 'REFRESH_DIR' + i, entry.file, entry.siblingPattern);
  }
  for (const [i, file] of reads.entries()) {
    params.push('-D', 'READ' + i + '=' + file);
    constraints.push('(allow file-read* (subpath (param "READ' + i + '")))');
  }
  return {
    file: '/usr/bin/sandbox-exec',
    prefix: [...params, '-p', constraints.join('\n'), target, ...prefix]
  };
}
