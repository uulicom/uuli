// Only Auto team commands receive their registered checkout. Other guest checks run on disposable copies. The native launcher is the sole entry
// point. The host never interprets the project's shell text.
import { startProjectBox } from '@uuli/platform';
import { constants, existsSync } from 'node:fs';
import {
  chmod,
  copyFile,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  symlink,
  unlink,
  realpath,
  rm,
  writeFile
} from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join, relative } from 'node:path';
import type { BoxResult, runBoxed } from './box.ts';
import { worktreeDesktop } from '../homes.ts';
import { boxRunning } from './guard.ts';
import { inside, refusalOf } from './scope.ts';
import { installSource, registryRelay } from './proxy.ts';
import { relay, relaySource } from './desktop-relay.ts';
export { desktopPreviewOwned } from './desktop-relay.ts';

type Options = Parameters<typeof runBoxed>[0];
export function desktopBoxAvailable() {
  const helper = process.env.UULI_PROJECT_HELPER;
  return worktreeDesktop() && !!helper && isAbsolute(helper) && existsSync(helper);
}

export function reviewedCommand(argv: string[]) {
  const script =
    argv[0] === '/bin/bash' &&
    ((argv.length === 3 && argv[1] === '-c') ||
      (argv.length === 5 && argv[1] === '--noprofile' && argv[2] === '--norc' && argv[3] === '-c'));
  if (script) return argv.at(-1);
  // A registered check can also be a list of words. Never promote arguments
  // containing shell syntax to a command string.
  return argv.length && argv.every((word) => /^[a-zA-Z0-9_./:@=+-]+$/.test(word))
    ? argv.join(' ')
    : undefined;
}

export async function snapshotProject(
  folder: string,
  dest: string,
  signal?: AbortSignal,
  linkPackages = false
) {
  const home = await realpath(homedir());
  let remaining = 512 * 1024 * 1024;
  let count = 50000;
  const links: [string, string][] = [];
  if (inside(folder, home) || inside(folder, dest) || refusalOf(folder, home)) throw Error('scope');
  async function copy(src: string, to: string, depth: number) {
    if (depth > 48 || (await realpath(src)) !== src) throw Error('directory');
    await mkdir(to, { mode: 0o700 });
    for (const name of await readdir(src)) {
      signal?.throwIfAborted();
      if (--count < 0) throw Error('limit');
      if (name.startsWith('.') && name !== '.bin') continue;
      if (/^id_(rsa|dsa|ecdsa|ed25519)|\.(?:key|pem|kdbx|pfx|jks|keystore)$/i.test(name)) continue;
      const from = join(src, name);
      const target = join(to, name);
      const st = await lstat(from);
      if (refusalOf(from, home, st.size)) continue;
      if (st.isSymbolicLink()) {
        // Only recreate local executable links whose targets survived copying.
        if (
          process.platform !== 'win32' &&
          basename(src) === '.bin' &&
          basename(dirname(src)) === 'node_modules'
        ) {
          const source = await realpath(from).catch(() => null);
          if (source && inside(dirname(src), source))
            links.push([target, join(dest, relative(folder, source))]);
        }
        continue;
      }
      if (st.isDirectory()) {
        if (linkPackages && process.platform === 'darwin' && name === 'node_modules') {
          // Mac workers can read the original dependency tree in their sandbox.
          // Keep just its top level writable for fresh bundler and test caches.
          if ((await realpath(from)) !== from) throw Error('directory');
          await mkdir(target, { mode: 0o700 });
          for (const pkg of await readdir(from)) {
            signal?.throwIfAborted();
            if (--count < 0) throw Error('limit');
            if (!pkg.startsWith('.') || pkg === '.bin')
              await symlink(join(from, pkg), join(target, pkg));
          }
          continue;
        }
        await copy(from, target, depth + 1);
        continue;
      }
      if (!st.isFile() || st.nlink !== 1) continue;
      if (st.size > 64 * 1024 * 1024 || (remaining -= st.size) < 0) throw Error('limit');
      const input = await open(
        from,
        constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
      );
      try {
        const valid = await input.stat();
        if (
          !valid.isFile() ||
          valid.nlink !== 1 ||
          valid.dev !== st.dev ||
          valid.ino !== st.ino ||
          valid.size !== st.size ||
          (await realpath(from)) !== from
        )
          throw Error('changed');
        const buffer = Buffer.allocUnsafe(st.size);
        let offset = 0;
        while (offset < buffer.length) {
          const { bytesRead } = await input.read(buffer, offset, buffer.length - offset);
          if (!bytesRead) throw Error('changed');
          offset += bytesRead;
        }
        await writeFile(target, buffer, { flag: 'wx', mode: st.mode & 0o111 ? 0o700 : 0o600 });
      } finally {
        await input.close();
      }
    }
  }
  await copy(folder, dest, 0);
  for (const [target, source] of links) {
    if ((await lstat(source).catch(() => null))?.isFile())
      await symlink(relative(dirname(target), source), target);
  }
}

// Run only the requested script from the private copy. This works without a
// package manager installed and never triggers installs, pre- or post-hooks.
export async function packageCommand(cwd: string, command: string) {
  const match =
    /^(?:npm|pnpm|yarn)\s+(?:(?:run|run-script)\s+([a-zA-Z0-9_.:-]+)|(test|start))(?:\s+--\s+([a-zA-Z0-9_./:@=+ -]+))?$/.exec(
      command.trim()
    );
  if (!match) return command;
  const file = join(cwd, 'package.json');
  if ((await lstat(file)).size > 1024 * 1024) throw Error('manifest');
  const entry = JSON.parse(await readFile(file, 'utf8')).scripts?.[match[1] ?? match[2]];
  if (typeof entry !== 'string' || !entry.trim() || entry.includes('\0')) throw Error('script');
  return entry + (match[3] ? ' ' + match[3] : '');
}

// Never copy any executable or user config from the caller's PATH. Use
// only the package tools installed alongside the desktop Node runtime.
async function packageTools(tools: string, windows: boolean) {
  const runtime = dirname(process.execPath);
  const modules = windows
    ? [
        join(runtime, 'node_modules'),
        join(homedir(), 'UuliWindows', 'node-v24.22.2-win-arm64', 'node_modules'),
        join(process.env.ProgramFiles ?? 'C:\\Program Files', 'nodejs', 'node_modules')
      ]
    : [
        join(runtime, '..', 'lib', 'node_modules'),
        join(homedir(), '.uuli-dev-all', 'tools', 'node', 'lib', 'node_modules'),
        '/usr/lib/node_modules',
        '/usr/share/nodejs'
      ];
  for (const [pkg, bins] of Object.entries({
    npm: { npm: 'npm-cli.js', npx: 'npx-cli.js' },
    pnpm: { pnpm: 'pnpm.cjs' },
    yarn: { yarn: 'yarn.js' }
  })) {
    const from = modules
      .map((dir) => join(dir, pkg))
      .find((path) => existsSync(join(path, 'package.json')));
    if (!from) continue;
    const dest = join(tools, pkg + '-lib');
    await cp(from, dest, { recursive: true, verbatimSymlinks: true });
    for (const [name, entry] of Object.entries(bins)) {
      const cli = pkg + '-lib/bin/' + entry;
      await writeFile(
        join(tools, name + (windows ? '.cmd' : '')),
        windows
          ? '@"%~dp0node.exe" "%~dp0' + cli + '" %*\r\n'
          : '#!/bin/sh\nexec "$(dirname "$0")/node" "$(dirname "$0")/' + cli + '" "$@"\n',
        { mode: 0o700, flag: 'wx' }
      );
    }
  }
}

// Do not expose existing login material or allow an inherited ACL to
// affect a file with another name outside the checkout.
async function reviewCheckout(folder: string, signal?: AbortSignal) {
  let left = 300000;
  async function visit(path: string, depth: number) {
    if (depth > 80 || --left < 0) throw Error('limit');
    signal?.throwIfAborted();
    const st = await lstat(path);
    if (st.isSymbolicLink() && process.platform === 'linux') return; // Landlock checks the target.
    if ((await realpath(path)) !== path || (!st.isDirectory() && (!st.isFile() || st.nlink !== 1)))
      throw Error('link');
    if (st.isDirectory()) {
      const files = await readdir(path);
      for (const name of files) {
        if (
          /^(?:\.env(?:\..*)?|\.netrc|\.npmrc|\.pypirc|\.ssh|\.aws|\.gnupg|id_(rsa|dsa|ecdsa|ed25519)|.*\.(?:p8|pem|key|p12|pfx|kdbx|keystore|jks))$/i.test(
            name
          ) &&
          !/^\.env\.(?:example|sample|template)$/i.test(name)
        )
          throw Error('private');
      }
      for (let i = 0; i < files.length; i += 16) {
        await Promise.all(files.slice(i, i + 16).map((name) => visit(join(path, name), depth + 1)));
      }
    }
  }
  await visit(folder, 0);
}

async function environment(
  root: string,
  cwd: string,
  preview: Options['preview'],
  auto = false,
  install = false
) {
  const bin = join(cwd, 'node_modules', '.bin');
  const windows = process.platform === 'win32';
  const tools = join(root, 'tools');
  const home = join(root, 'home');
  await mkdir(tools, { mode: 0o700 });
  await mkdir(home, { mode: 0o700 });
  const node = join(tools, windows ? 'node.exe' : 'node');
  await copyFile(process.execPath, node);
  if (!windows) await chmod(node, 0o700);
  const env: NodeJS.ProcessEnv = {
    HOME: home,
    TEMP: home,
    TMP: home,
    TMPDIR: home,
    CI: '1',
    LANG: 'C.UTF-8',
    OPENSSL_CONF: windows ? 'NUL' : '/dev/null',
    npm_config_offline: 'true',
    npm_config_update_notifier: 'false',
    BROWSER: 'none'
  };
  if (windows) {
    const system = process.env.SystemRoot;
    if (!system || !isAbsolute(system)) throw Error('system');
    Object.assign(env, {
      SystemRoot: system,
      ProgramFiles: process.env.ProgramFiles,
      ProgramData: process.env.ProgramData,
      SystemDrive: process.env.SystemDrive,
      NODE_OPTIONS: '--preserve-symlinks --preserve-symlinks-main',
      windir: system,
      COMSPEC: join(system, 'System32', 'cmd.exe'),
      USERPROFILE: home,
      LOCALAPPDATA: home,
      APPDATA: home,
      PATHEXT: '.COM;.EXE;.BAT;.CMD',
      PATH: [tools, bin, join(system, 'System32')].join(delimiter)
    });
  } else env.PATH = [tools, bin, '/usr/bin', '/bin'].join(delimiter);
  if (auto) {
    await packageTools(tools, windows);
    env.npm_config_cache = join(home, 'npm');
    env.npm_config_audit = 'false';
    if (install) {
      delete env.npm_config_offline;
      const preload = join(tools, 'registry.cjs');
      await writeFile(preload, installSource, { flag: 'wx', mode: 0o600 });
      env.NODE_OPTIONS = (env.NODE_OPTIONS ?? '') + ' --require ' + JSON.stringify(preload);
    }
  }
  if (preview) {
    const preload = join(tools, 'listen.cjs');
    await writeFile(preload, relaySource, { flag: 'wx', mode: 0o600 });
    env.NODE_OPTIONS = (env.NODE_OPTIONS ?? '') + ' --require ' + JSON.stringify(preload);
    env.PORT = String(preview.port);
    env.HOST = '127.0.0.1';
  }
  return env;
}

export async function runDesktopBox(opts: Options): Promise<BoxResult> {
  const start = performance.now();
  const failed = (why: string): BoxResult => ({
    started: false,
    code: null,
    signal: null,
    timedOut: false,
    ms: Math.round(performance.now() - start),
    out: '',
    printed: 0,
    why
  });
  const preview = opts.preview;
  if (
    !desktopBoxAvailable() ||
    (opts.net && (!opts.autoWorktree || opts.net.kind !== 'packages' || !!preview)) ||
    opts.identity ||
    opts.connected ||
    preview?.internet ||
    preview?.files?.length ||
    preview?.workerBindings ||
    Object.keys(preview?.variables ?? {}).length
  )
    return failed('This isolated run cannot use extra files, credentials or network access.');
  if (preview && (!Number.isInteger(preview.port) || preview.port < 1024 || preview.port > 65535))
    return failed('Choose a local preview port.');
  const command = reviewedCommand(opts.argv);
  if (!command || command.includes('\0')) return failed('Use a reviewed shell command.');
  const folder = await realpath(opts.folder);
  const cwd = opts.cwd ? await realpath(opts.cwd) : folder;
  if (!inside(folder, cwd) || opts.signal?.aborted)
    return failed('The work session is no longer available.');
  const root = await mkdtemp(join(tmpdir(), 'uuli-check-'));
  const ended = boxRunning(preview ? folder : undefined, preview?.developer);
  try {
    const checkout = opts.autoWorktree ? folder : undefined;
    if (checkout) await reviewCheckout(checkout, opts.signal);
    else await snapshotProject(folder, join(root, 'project'), opts.signal);
    const copied = checkout ? cwd : join(root, 'project', relative(folder, cwd));
    const script = checkout ? command : await packageCommand(copied, command);
    const env = await environment(root, copied, preview, !!checkout, !!opts.net);
    if (process.platform === 'win32') await writeFile(join(root, 'active'), '1', { flag: 'wx' });
    const ms = preview ? preview.remaining() : (opts.ms ?? 3600000);
    if (!Number.isFinite(ms) || ms <= 0 || opts.signal?.aborted)
      return failed('The work session ended.');
    const linux = process.platform === 'linux';
    if (preview?.portClaim && !preview.portClaim.handoff(preview.port))
      return failed('The preview reservation changed. Nothing ran.');
    const child = startProjectBox(root, relative(folder, cwd) || '.', script, env, checkout);
    return await new Promise<BoxResult>((resolve) => {
      let timedOut = false,
        finished = false,
        out = '',
        printed = 0;
      function stop() {
        if (!child.pid || finished) return;
        try {
          if (linux) process.kill(-child.pid, 'SIGKILL');
          else {
            // Give the launcher time to close the job and delete its profile.
            void unlink(join(root, 'active')).catch(() => {});
            setTimeout(() => {
              if (!finished) child.kill('SIGKILL');
            }, 1900).unref();
          }
        } catch {
          /*Already stopped.*/
        }
      }
      function log(text: string) {
        printed += text.length;
        if (preview) preview.evidence?.observe(text);
        else out = (out + text).slice(-12000);
      }
      let timer: NodeJS.Timeout;
      function deadline() {
        const remaining = preview?.remaining() ?? 0;
        if (remaining > 0 && Number.isFinite(remaining))
          timer = setTimeout(deadline, Math.min(remaining, 2147483647));
        else {
          timedOut = true;
          stop();
        }
      }
      timer = setTimeout(deadline, Math.min(ms, 2147483647));
      child.stderr.setEncoding('utf8').on('data', log);
      const disconnect = preview
        ? relay(child, preview.port, preview.onGroup, log, stop)
        : opts.net
          ? registryRelay(child, opts.net.hosts, log, stop)
          : undefined;
      if (!preview && !opts.net) {
        child.stdin.on('error', () => {}).end();
        child.stdout.setEncoding('utf8').on('data', log);
      }
      opts.signal?.addEventListener('abort', stop, { once: true });
      if (opts.signal?.aborted) stop();
      child.once('error', () => finish(null, null));
      child.once('exit', (code, signal) => {
        if (linux) stop();
        if (!child.pid) finish(code, signal);
      });
      child.once('close', finish);
      function finish(code: number | null, signal: NodeJS.Signals | null) {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        opts.signal?.removeEventListener('abort', stop);
        disconnect?.();
        if (!child.pid || code === 125)
          return resolve(
            failed('Uuli could not start an isolated process. No unrestricted command was run.')
          );
        resolve({
          started: true,
          code,
          signal,
          timedOut,
          ms: Math.round(performance.now() - start),
          out: out.replace(/\r\n?/g, '\n').split('\n').slice(-200).join('\n'),
          printed
        });
      }
    });
  } catch {
    return failed(
      opts.autoWorktree
        ? 'Uuli could not isolate this worktree. Check for private files or unsafe links.'
        : 'Uuli could not prepare a private copy of this project. Check its size and access.'
    );
  } finally {
    ended();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
}
