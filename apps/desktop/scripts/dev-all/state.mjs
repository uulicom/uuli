// Runs as the desktop user on each OS. No listeners and no saved shell credentials.
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
  renameSync,
  rmSync,
  readdirSync,
  lstatSync,
  symlinkSync,
  copyFileSync,
  realpathSync
} from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { join, dirname, resolve, basename } from 'node:path';
import { createConnection } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

export const home = join(homedir(), '.uuli-dev-all');
export const digest = (data) => createHash('sha256').update(data).digest('hex');
const mac = process.platform === 'darwin';
const active = join(home, 'active.json');
const current = join(home, 'src');
const read = (file) => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null);
export function save(file, value) {
  const tmp = file + '.' + process.pid;
  writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 });
  renameSync(tmp, file);
}
function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    if (e.code === 'ESRCH') return false;
    throw e;
  }
}
function session() {
  const info = read(join(home, 'session.json'));
  if (!info || !Number.isSafeInteger(info.pid) || info.pid <= 0 || !alive(info.pid)) return null;
  const exe = mac
    ? join(homedir(), 'Applications/Uuli Dev.app/Contents/MacOS/Uuli Dev')
    : join(
        home,
        'bin',
        basename(dirname(info.exe)),
        process.platform === 'win32' ? 'uuli.exe' : 'uuli'
      );
  if (
    (info.profile && info.profile !== 'daily') ||
    (info.port && info.port !== 4610) ||
    !/^[a-f0-9]{64}$/.test(info.instance) ||
    realpathSync(info.exe) !== realpathSync(exe)
  )
    throw Error('Unrecognized Dev process');
  return info;
}
function listening() {
  return new Promise((ok, fail) => {
    const s = createConnection(4610, '127.0.0.1');
    s.once('connect', () => {
      s.destroy();
      ok(true);
    });
    s.once('error', (e) => (e.code === 'ECONNREFUSED' ? ok(false) : fail(e)));
  });
}
export async function stop() {
  const info = session();
  if (!info) {
    if (await listening())
      throw Error('Port 4610 is occupied by an unmanaged runtime. Leave it running.');
    return;
  }
  const req = join(home, 'request-' + info.instance),
    busy = join(home, 'busy-' + info.instance);
  rmSync(busy, { force: true });
  writeFileSync(req, 'quit', { flag: 'wx' });
  try {
    for (let i = 0; i < 150; i++) {
      if (existsSync(busy))
        throw Error('Dev has active work or could not confirm idle. Retry when idle.');
      if (!alive(info.pid) && !(await listening())) return;
      await sleep(500);
    }
    throw Error('Waiting for Dev to close. No force stop attempted.');
  } finally {
    rmSync(req, { force: true });
  }
}
export function classify(prev, next) {
  if (!prev || prev.source !== next.source) return 'native';
  const changed = [...new Set([...Object.keys(prev.files), ...Object.keys(next.files)])].filter(
    (p) => prev.files[p] !== next.files[p]
  );
  if (
    changed.some(
      (p) =>
        p.startsWith('apps/desktop/src-tauri/') ||
        p.startsWith('apps/desktop/gnome/') ||
        p.startsWith('apps/desktop/helpers/') ||
        p.endsWith('/install-dev.mjs')
    )
  )
    return 'native';
  if (
    changed.some(
      (p) =>
        !/^apps\/(core\/src\/.*\.(svelte|css)|desktop\/scripts\/dev-all\/[^/]+)$/.test(p) ||
        !next.files[p] ||
        !prev.files[p]
    )
  )
    return 'core';
  return 'hot';
}
export function check(dir, manifest) {
  for (const [p, sha] of Object.entries(manifest.files)) {
    const f = join(dir, p);
    if (!lstatSync(f).isFile() || digest(readFileSync(f)) !== sha)
      throw Error('Snapshot mismatch at ' + p);
  }
}
// The source archive intentionally excludes weights. Prepare both embedding
// spaces before stopping Dev, including English for existing profiles.
export async function prepareSearch(dir, cache, modelStore) {
  const base = join(dir, 'packages/models');
  const view = mkdtempSync(join(base, '.search-'));
  try {
    const store = modelStore(cache, view, async (url, receive) => {
      appendFileSync(join(cache, 'downloads.log'), new Date().toISOString() + ' ' + url + '\n');
      await receive();
    });
    for (const pack of ['search', 'english']) await store.ensure(pack);
    const assets = join(base, 'assets');
    // Only the incoming, disposable staging copy can be a retry.
    rmSync(assets, { recursive: true, force: true });
    renameSync(view, assets);
  } finally {
    rmSync(view, { recursive: true, force: true });
  }
}
function linkWorkspaces(dir) {
  if (process.platform !== 'win32') return;
  const scope = join(dir, 'node_modules/@uuli');
  for (const name of readdirSync(scope)) {
    const link = join(scope, name);
    if (!lstatSync(link).isSymbolicLink()) continue;
    const path = ['apps', 'packages']
      .map((folder) => join(dir, folder, name))
      .find((p) => existsSync(join(p, 'package.json')));
    if (!path) throw Error('Unknown workspace ' + name);
    rmSync(link);
    symlinkSync(path, link, 'junction');
  }
}
export async function operate(action, id, platform, source = current, sidebar = false) {
  if (action === 'focus') {
    const info = session();
    if (!info) throw Error('Dev is closed');
    writeFileSync(join(home, 'request-' + info.instance), 'focus');
    return;
  }
  if (!/^[a-f0-9]{8}-[a-f0-9]{10}$/.test(id)) throw Error('Invalid build');
  const incoming = join(home, 'incoming', id);
  const next = read(join(incoming, 'snapshot.json'));
  if (next?.id !== id) throw Error('Missing snapshot');
  next.source = source;
  const prev = read(active);
  if (
    prev?.id !== id &&
    read(join(home, 'previous.json'))?.id === id &&
    ['packages/memory/src/migrate.ts', 'packages/memory/src/schema.ts'].some(
      (p) => prev?.files[p] !== next.files[p]
    )
  )
    throw Error('Refusing rollback across storage changes');
  const kind = classify(prev, next);
  const reuse =
    !mac &&
    prev &&
    existsSync(join(current, 'node_modules/vite/package.json')) &&
    [...new Set([...Object.keys(prev.files), ...Object.keys(next.files)])]
      .filter((p) => /(^|\/)package(-lock)?\.json$/.test(p))
      .every((p) => prev.files[p] === next.files[p]);
  const running = () => {
    const info = session();
    return info && (mac || basename(dirname(info.exe)) === prev?.binary);
  };
  if (action === 'plan') {
    check(mac ? source : incoming, next);

    const plan = kind === 'hot' && !running() ? 'core' : kind;
    if (!mac && plan !== 'hot') {
      const runtime = 'packages/models/src/runtime.ts';
      if (!next.files[runtime] || !next.files['packages/models/runtime.json'])
        throw Error('Missing local search runtime in Dev snapshot');
      const { modelStore } = await import(pathToFileURL(join(incoming, runtime)).href);
      await prepareSearch(incoming, join(home, 'search-cache'), modelStore);
    }
    return plan + (reuse ? ' reuse' : '');
  }
  if (action === 'activate') {
    check(mac ? source : incoming, next);
    const hot = kind === 'hot' && running();
    next.binary = kind === 'native' ? id : prev.binary;
    if (hot) {
      if (!mac) {
        for (const [p, sha] of Object.entries(next.files))
          if (prev.files[p] !== sha) copyFileSync(join(incoming, p), join(current, p));
      }
      check(source, next);
      await sleep(800);
    } else if (!mac) {
      const exe = join(
        home,
        'bin',
        next.binary,
        process.platform === 'win32' ? 'uuli.exe' : 'uuli'
      );
      if (
        !lstatSync(exe).isFile() ||
        (!reuse && !existsSync(join(incoming, 'node_modules/vite/package.json')))
      )
        throw Error('Build incomplete');
      await stop();
      const previous = join(home, 'previous');
      if (existsSync(current)) {
        if (!prev && !existsSync(join(current, 'snapshot.json')))
          throw Error('Unknown source directory');
        if (existsSync(previous) && !existsSync(join(previous, 'snapshot.json')))
          throw Error('Unknown backup');
        rmSync(previous, { recursive: true, force: true });
        renameSync(current, previous);
      }
      const moved = [];
      try {
        if (reuse) {
          const dirs = [
            '.',
            ...Object.keys(next.files)
              .filter((p) => /^(apps|packages)\/[^/]+\/package.json$/.test(p))
              .map((p) => dirname(p))
          ];
          for (const dir of dirs) {
            const path = join(dir, 'node_modules');
            if (existsSync(join(previous, path))) {
              renameSync(join(previous, path), join(incoming, path));
              moved.push(path);
            }
          }
        }
        renameSync(incoming, current);
        linkWorkspaces(current);
        mkdirSync(incoming, { recursive: true });
        save(join(incoming, 'snapshot.json'), next);
      } catch (e) {
        for (const path of moved)
          renameSync(join(existsSync(current) ? current : incoming, path), join(previous, path));
        if (existsSync(current)) renameSync(current, join(home, 'failed-' + Date.now()));
        if (existsSync(previous)) renameSync(previous, current);
        throw e;
      }
    }
    save(join(home, 'pending.json'), next);
    return hot ? 'hot' : next.binary;
  }
  if (action === 'sidebar') {
    action = 'verify';
    sidebar = true;
  }
  if (action !== 'verify') throw Error('Unknown action');
  const pending = read(join(home, 'pending.json'));
  if (pending?.id !== id) throw Error('Unexpected pending build');
  check(source, next);
  const nonce = randomBytes(8).toString('hex'),
    label = platform + ' · ' + id.slice(-10);
  const probe = { id, nonce, label, source, sidebar: sidebar ? Date.now() : 0 };
  for (let i = 0; i < 180; i++) {
    if (i % 10 === 0) save(join(home, 'probe.json'), probe);
    await sleep(500);
    const ack = read(join(home, 'rendered.json'));
    if (ack?.nonce !== nonce || ack.id !== id || !alive(ack.pid)) continue;
    const info = session();
    if (!info || (!mac && basename(dirname(info.exe)) !== pending.binary)) continue;
    if (sidebar) {
      const match = /^rail (-?\d+),(-?\d+) at (\d+)$/.exec(ack.layout);
      if (!match || Number(match[3]) < 640) continue;
      const offset = mac ? 44 : 0;
      if ([match[1], match[2]].some((value) => Math.abs(Number(value) - offset) > 2))
        throw Error('Unexpected sidebar alignment: ' + ack.layout);
    }
    if (prev && prev.id !== id) save(join(home, 'previous.json'), prev);
    save(active, pending);
    if (!mac && kind === 'hot') {
      // A verified UI edit no longer needs a second copy of the checkout.
      rmSync(incoming, { recursive: true, force: true });
    }
    return label + (ack.layout ? ' (' + ack.layout + ')' : '');
  }
  throw Error('No authenticated window receipt for ' + label);
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  console.log(await operate(...process.argv.slice(2)));
}
