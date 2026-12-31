import { readFileSync, existsSync, mkdirSync, realpathSync, rmSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { writeFileSync, renameSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import { parseArgs } from 'node:util';
import { home, operate, save, stop } from './state.mjs';
import { guest, guests, run, prepareMacSearch } from './guest.mjs';
import { snapshot, restore } from './snapshot.mjs';

const root = realpathSync(resolve(import.meta.dirname, '../../../..'));
const { values: args } = parseArgs({
  options: {
    sidebar: { type: 'boolean' },
    only: { type: 'string' },
    focus: { type: 'string' },
    retry: { type: 'string' },
    'after-turn': { type: 'string' },
    include: { type: 'string', multiple: true },
    overlay: { type: 'string' },
    'overlay-list': { type: 'string' },
    'snapshot-only': { type: 'boolean' }
  }
});
const names = ['Mac', ...Object.keys(guests)];
const pick = args.focus ?? args.only;
const targets = pick
  ? names.filter((n) => pick.toLowerCase().split(',').includes(n.toLowerCase()))
  : names;
if (!targets.length || (pick && targets.length !== pick.split(',').length))
  throw Error('Choose Mac, Windows, Ubuntu or Fedora.');
if (process.platform !== 'darwin' || !process.version.startsWith('v24.'))
  throw Error('Run from a Mac with Node 24.');
mkdirSync(home, { recursive: true, mode: 0o700 });
const read = (file) => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {});
const config = read(join(home, 'config.json'));
const lock = join(home, 'updating');
try {
  mkdirSync(lock);
} catch {
  throw Error('Another update is in progress. Check ' + lock);
}
try {
  const retry = args.retry ?? (args.focus ? read(join(home, 'last.json')).id : undefined);
  const needLinux = targets.some((name) => name === 'Ubuntu' || name === 'Fedora');
  const integrated = existsSync(join(root, 'apps/desktop/src-tauri/tauri.packages.conf.json'));
  const linux = needLinux && (args.overlay ?? (integrated ? undefined : config.overlay));
  const list = linux && (args['overlay-list'] ?? (args.overlay ? undefined : config.list));
  const extras = args.include ?? [];
  const record = retry
    ? restore(retry)
    : snapshot(
        root,
        extras,
        linux && realpathSync(linux),
        list ? readFileSync(list, 'utf8').trim().split('\n') : []
      );
  const { id, overlay } = record;
  const from = args['after-turn'];
  let perform = (action) => action();
  if (from !== undefined) {
    if (
      !process.send ||
      !args.retry ||
      Object.keys(args).length !== 2 ||
      overlay ||
      !record.assets.linux
    )
      throw Error('Queue a reviewed plan with scripts/dev-update.mjs.');
    const { requireBaseline, whenIdle } = await import('../../../../scripts/dev-update.mjs');
    requireBaseline(
      from,
      read(join(home, 'active.json')),
      read(join(home, 'last.json')),
      read(join(home, 'report.json'))
    );
    if (snapshot(root, []).id !== id) throw Error('The checkout changed after review.');
    perform = whenIdle;
  }
  save(join(lock, 'owner.json'), { id, targets, startedAt: Date.now() });
  console.log('Dev', id, overlay ? '(Linux overlay ' + overlay + ')' : '');
  if (!args.focus) save(join(home, 'last.json'), { id });
  if (from !== undefined) {
    process.send({ id });
    process.disconnect();
    await sleep(10000);
    if (snapshot(root, []).id !== id) throw Error('The checkout changed after queueing.');
  }
  if (!args['snapshot-only']) {
    const updates = await Promise.all(
      targets.map(async (name) => {
        const start = Date.now();
        const log = (message) => console.log('[' + name + '] ' + message);
        let result,
          ok = false;
        try {
          result = await perform(() =>
            name === 'Mac' ? mac(record, log) : guest(name, record, !!args.focus, log, args.sidebar)
          );
          ok = true;
        } catch (e) {
          result = e.message;
          process.exitCode = 1;
        }
        const elapsed = Math.round((Date.now() - start) / 1000);
        log((ok ? 'OK ' : 'Blocked ') + result + ' (' + elapsed + 's)');
        return { name, ok, result, elapsed };
      })
    );
    const file = join(home, 'report.json');
    const previous = read(file);
    const report = [
      ...updates,
      ...(previous.id === id ? previous.report.filter((item) => !targets.includes(item.name)) : [])
    ];
    if (!args.focus) {
      save(file, { id, overlay, report });
      const folder = join(home, 'Focus');
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      const quote = (s) => "'" + s.replaceAll("'", "'\\''") + "'";
      for (const { name, ok } of updates) {
        if (!ok) continue;
        const command = join(folder, name + '.command');
        const temp = command + '.' + process.pid;
        writeFileSync(
          temp,
          '#!/bin/sh\nexec ' +
            quote(process.execPath) +
            ' ' +
            quote(process.argv[1]) +
            ' --focus ' +
            name +
            '\n',
          { mode: 0o700, flag: 'wx' }
        );
        renameSync(temp, command);
      }
      console.log('Focus shortcuts: ' + pathToFileURL(folder).href);
    }
    if (process.exitCode)
      console.log(
        'Retry only failed targets with npm run dev:all -- --retry ' +
          id +
          ' --only ' +
          report
            .filter((r) => !r.ok)
            .map((r) => r.name)
            .join(',')
      );
  }
} finally {
  rmSync(lock, { recursive: true, force: true });
}

async function mac(record, log) {
  const { id } = record;
  const control = (action) => operate(action, id, 'Mac', root, args.sidebar);
  if (args.focus) {
    await control('focus');
    return 'focused';
  }
  const directory = join(home, 'incoming', id);
  mkdirSync(directory, { recursive: true });
  save(join(directory, 'snapshot.json'), record.assets.common.manifest);
  const kind = await control('plan');
  await prepareMacSearch(root);
  log(kind + ' update');
  const npm = (action) =>
    run('npm', ['run', 'dev:' + action, '-w', '@uuli/desktop'], null, { cwd: root });
  if (kind === 'native') await npm('build');
  if (kind !== 'hot') {
    await stop();
    if (kind === 'native') await npm('install');
  }
  const binary = await control('activate');
  if (binary !== 'hot') await npm('open');
  return control('verify');
}
