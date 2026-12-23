import { spawn } from 'node:child_process';
import {
  readFileSync,
  existsSync,
  copyFileSync,
  mkdirSync,
  rmSync,
  lstatSync,
  symlinkSync
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { save } from './state.mjs';
import { randomBytes } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { archives } from './snapshot.mjs';

export const guests = {
  Windows: 'Windows 11',
  Ubuntu: 'Ubuntu 24.04.3 ARM64',
  Fedora: 'Fedora 44 ARM64'
};
export function run(file, args, input, options = {}) {
  return new Promise((ok, fail) => {
    const proc = spawn(file, args, { timeout: 1200000, ...options });
    let out = '',
      err = '';
    proc.stdout.on('data', (b) => (out = (out + b.toString()).slice(-4096)));
    proc.stderr.on('data', (b) => (err = (err + b.toString()).slice(-4096)));
    proc.stdin.on('error', (e) => {
      if (e.code !== 'EPIPE') fail(e);
    });
    proc.on('error', fail);
    proc.on('close', (code, sig) =>
      code === 0
        ? ok(out.trim())
        : fail(Error((err || out || sig || 'exit ' + code).trim().slice(-1000)))
    );
    proc.stdin.end(input);
  });
}

// A Git worktree has source but no ignored weights. Resolve the main checkout
// through Git even for worktrees outside the repository. Never replace local files.
export async function prepareMacSearch(root, execute = run) {
  const assets = join(root, 'packages/models/assets');
  if (!lstatSync(assets, { throwIfNoEntry: false })) {
    const common = await execute(
      'git',
      ['rev-parse', '--path-format=absolute', '--git-common-dir'],
      null,
      { cwd: root }
    );
    const shared = join(dirname(common), 'packages/models/assets');
    if (existsSync(shared)) symlinkSync(shared, assets, 'dir');
  }
  if (!existsSync(assets))
    throw Error(
      'Missing Mac Dev models. Prepare packages/models/assets in the main checkout or repair the worktree link.'
    );
  // Verify inference, not just the directory, before stopping a working Dev session.
  const probe = `
    import {embed, setEmbedder} from '@uuli/models';
    for (const model of ['multilingual-e5-small', 'bge-small-en']) {
      setEmbedder(model);
      const [v] = await embed(['Uuli Dev search check']);
      if (v.length !== 384 || !v.every(Number.isFinite)) process.exit(1);
    }
    process.exit(0);`;
  try {
    await execute(process.execPath, ['--input-type=module', '-e', probe], null, {
      cwd: root,
      timeout: 30000
    });
  } catch {
    throw Error(
      'Mac Dev cannot run local search. Check dependencies and search weights in packages/models/assets before retrying.'
    );
  }
}

// A lost Parallels response can mean the command already ran. Only replay
// repeatable work, never activation or a desktop launch.
export async function repeatable(operation, canRetry = () => true) {
  try {
    return await operation();
  } catch (e) {
    if (!/PrlJob_Get(Result|RetCode)/.test(e.message)) throw e;
    await sleep(500);
    if (!canRetry()) throw e;
    return operation();
  }
}

// Parallels opens a fresh console for each powershell.exe. Use the GUI script
// host once. Only this job's source and receipt pass through the mapped folder.
async function windows(vm, record, focus, sidebar) {
  const name = 'job-' + randomBytes(12).toString('hex') + '.nosync';
  const dir = join(homedir(), 'Documents/UuliDevTransfer', name);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    for (const f of ['windows.vbs', 'windows-job.mjs', 'state.mjs'])
      copyFileSync(join(import.meta.dirname, f), join(dir, f));
    if (!focus) copyFileSync(join(archives, record.id, 'common.tgz'), join(dir, 'source.tgz'));
    save(join(dir, 'request.json'), {
      id: record.id,
      sha: record.assets.common.sha,
      focus,
      sidebar
    });
    const script = String.raw`\\Mac\Home\Documents\UuliDevTransfer` + '\\' + name + '\\windows.vbs';
    const receipt = join(dir, 'result.json');
    let failure;
    await repeatable(
      () => run('prlctl', ['exec', vm, '--current-user', 'wscript.exe', '//B', '//NoLogo', script]),
      () => !existsSync(join(dir, 'started.json')) && !existsSync(receipt)
    ).catch((e) => {
      failure = e;
    });
    // A completed GUI process and its shared files can become visible in either order.
    for (let n = 0; n < 4800 && !existsSync(receipt); n++) {
      if (n >= 40 && !existsSync(join(dir, 'started.json'))) break;
      await sleep(250);
    }
    if (!existsSync(receipt))
      throw (
        failure ??
        Error('No Windows receipt. Check Parallels Documents sharing and Windows Script Host.')
      );
    const { error, result } = JSON.parse(readFileSync(receipt, 'utf8'));
    if (error || !result) throw Error(error || 'Missing Windows result');
    return result;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function linux(vm, record, name, focus, sidebar, log) {
  const id = record.id;
  const sh = (cmd, data) =>
    run(
      'prlctl',
      ['exec', vm, '--current-user', 'set -eu; umask 077; r="$HOME/.uuli-dev-all"; ' + cmd],
      data
    );
  const scripts = 'apps/desktop/scripts/dev-all';
  const control = focus ? '$r/src/' + scripts : '$r/control/' + id;
  const state = (action) =>
    sh('"$r/tools/node/bin/node" "' + control + '/state.mjs" ' + action + ' ' + id + ' ' + name);
  if (focus) {
    await state('focus');
    return 'focused';
  }
  if (!record.assets.linux)
    throw Error('Missing matching Linux source. Configure the reviewed Linux overlay.');
  const { sha } = record.assets.linux;
  await repeatable(() =>
    sh(
      'd="$r/incoming/' +
        id +
        '"; a="$r/' +
        id +
        '.tgz"; mkdir -p "$d" "' +
        control +
        '"; cat > "$a"; ' +
        'echo "' +
        sha +
        '  $a" | sha256sum -c -; tar -xzf "$a" -C "$d"; cp "$d/' +
        scripts +
        '/"* "' +
        control +
        '/"; rm "$a"',
      readFileSync(join(archives, id, 'linux.tgz'))
    )
  );
  const helper = (action, binary = id, kind = 'native', reuse = false) =>
    sh(
      'bash "' +
        control +
        '/linux.sh" ' +
        binary +
        ' ' +
        action +
        ' ' +
        kind +
        (reuse ? ' reuse' : '')
    );
  await repeatable(() => helper('preflight'));
  const [kind, reuse] = (await repeatable(() => state('plan'))).split(' ');
  if (!['hot', 'core', 'native'].includes(kind)) throw Error('Unexpected update type ' + kind);
  log(kind + ' update' + (reuse ? ' with cached dependencies' : ''));
  if (kind !== 'hot') await repeatable(() => helper('prepare', id, kind, !!reuse));
  const binary = await state('activate');
  if (binary !== 'hot') {
    if (!/^[a-f0-9]{8}-[a-f0-9]{10}$/.test(binary)) throw Error('Unexpected launcher ID ' + binary);
    log('launching Dev');
    await helper('launch', binary, kind);
  }
  return repeatable(() => state(sidebar ? 'sidebar' : 'verify'));
}

export async function guest(name, record, focus, log, sidebar) {
  const vm = guests[name];
  const status = await run('prlctl', ['list', '-a', '-o', 'name,status', '--no-header', vm]);
  if (!/\brunning\s*$/i.test(status)) throw Error(vm + ' is not running');
  if (!focus) log('transferring and checking source');
  const result = await (name === 'Windows'
    ? windows(vm, record, focus, sidebar)
    : linux(vm, record, name, focus, sidebar, log));
  if (focus) await run('open', [join(homedir(), 'Parallels', vm + '.pvm')]);
  return result;
}
