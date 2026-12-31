// A one-shot handoff for the agent whose own Dev window may need to close.
import { fork } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { home } from '../apps/desktop/scripts/dev-all/state.mjs';
import { snapshot } from '../apps/desktop/scripts/dev-all/snapshot.mjs';

const root = realpathSync(resolve(import.meta.dirname, '..'));
const names = ['Mac', 'Windows', 'Ubuntu', 'Fedora'];
const build = /^[a-f0-9]{8}-[a-f0-9]{10}$/;
const read = (file) => JSON.parse(readFileSync(join(home, file + '.json'), 'utf8'));

export function receipts(id, active, last, report) {
  const valid = build.test(id) && last.id === id && report.id === id && !report.overlay;
  return names.map((name) => {
    const rows =
      valid && Array.isArray(report.report) ? report.report.filter((r) => r.name === name) : [];
    const row = rows[0];
    const label = name + ' · ' + id.slice(-10);
    const ok =
      rows.length === 1 &&
      row.ok === true &&
      (row.result === label || row.result?.startsWith(label + ' ')) &&
      (name !== 'Mac' || active.id === id);
    return { name, ok };
  });
}

export function requireBaseline(from, active, last, report) {
  if (!receipts(from, active, last, report).every((r) => r.ok))
    throw Error('Dev changed or a desktop is missing. Check status and review the plan again.');
}

export function changes(before, after) {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .sort()
    .filter((p) => before[p] !== after[p])
    .map((p) => (!after[p] ? 'D' : !before[p] ? 'A' : 'M') + ' ' + p);
}

// Only a confirmed busy response is safe to repeat. A launch or build failure needs review.
export async function whenIdle(action, wait = sleep) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await action();
    } catch (e) {
      if (
        attempt >= 3 ||
        !e.message?.includes('Dev has active work or could not confirm idle. Retry when idle.')
      )
        throw e;
      await wait(30000);
    }
  }
}

export function verification(id, active, last, report) {
  const desktops = receipts(id, active, last, report);
  const count = desktops.filter((r) => r.ok).length;
  return {
    outcome: count === names.length ? 'verified' : count ? 'partial' : 'unverified',
    id,
    desktops
  };
}

function verify(expected) {
  if (expected !== undefined && !build.test(expected)) throw Error('Expected a Dev build ID.');
  const locked = () => existsSync(join(home, 'updating'));
  const busy = () => {
    let owner = null;
    try {
      const { id, targets, startedAt } = read('updating/owner');
      if (build.test(id) && Array.isArray(targets) && Number.isSafeInteger(startedAt))
        owner = { id, targets: names.filter((name) => targets.includes(name)), startedAt };
    } catch {
      // A launcher may still be preparing its snapshot or releasing its lock.
    }
    return { outcome: 'busy', owner };
  };
  if (locked()) return busy();
  const last = read('last');
  const id = expected ?? last.id;
  if (!build.test(id)) throw Error('Expected a Dev build ID.');
  const active = read('active');
  const result = verification(id, active, last, read('report'));
  if (locked()) return busy();
  if (read('last').id !== last.id || read('active').id !== active.id) return { outcome: 'changed' };
  return result;
}

function status(expected) {
  const last = read('last');
  const id = expected ?? last.id;
  if (!build.test(id)) throw Error('Expected a Dev build ID.');
  const active = read('active');
  console.log('Mac source', active.source);
  console.log('Mac build', active.id);
  if (existsSync(join(home, 'updating'))) {
    console.log('Update in progress or lock held. Latest requested build', last.id);
    process.exitCode = 1;
    return;
  }
  console.log('Checking receipts for', id);
  for (const { name, ok } of receipts(id, active, last, read('report'))) {
    console.log(name, ok ? 'verified' : 'unverified');
    if (!ok) process.exitCode = 1;
  }
}

function plan(json) {
  if (existsSync(join(home, 'updating'))) throw Error('Another Dev update is in progress.');
  const active = read('active');
  requireBaseline(active.id, active, read('last'), read('report'));
  const proposed = snapshot(root, []);
  if (!proposed.assets.linux || proposed.overlay)
    throw Error('Use a checkout with integrated Linux support.');
  if (json)
    return console.log(
      JSON.stringify({
        outcome: active.id === proposed.id ? 'unchanged' : 'planned',
        from: active.id,
        id: proposed.id,
        changes: changes(active.files, proposed.assets.common.manifest.files),
        includesUntracked: false
      })
    );
  console.log('From', active.id, active.source);
  console.log('Proposed', proposed.id, root);
  const diff = changes(active.files, proposed.assets.common.manifest.files);
  for (const line of diff) console.log(line);
  console.log(diff.length, 'changes compared with Mac Dev. Untracked files are excluded.');
  if (active.id !== proposed.id)
    console.log('After review, run node scripts/dev-update.mjs queue', active.id, proposed.id);
}

async function queue(from, id, json) {
  if (!build.test(from) || !build.test(id) || id === from)
    throw Error('Use the two different IDs from plan.');
  const child = fork(
    join(root, 'apps/desktop/scripts/dev-all/run.mjs'),
    ['--after-turn', from, '--retry', id],
    { cwd: root, detached: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'], execArgv: [] }
  );
  await new Promise((done, fail) => {
    child.once('error', fail);
    child.once('exit', () =>
      fail(Error('Could not queue. Check status, the source files and the plan.'))
    );
    child.once('message', (message) => {
      if (message.id !== id) return fail(Error('Unexpected build.'));
      child.unref();
      done();
    });
  });
  if (json) return console.log(JSON.stringify({ outcome: 'queued', from, id }));
  console.log(
    'Queued',
    id,
    'for four desktops. End this turn. Check later with node scripts/dev-update.mjs status',
    id
  );
}

if (import.meta.main) {
  const [action, ...args] = process.argv.slice(2);
  const json = args.at(-1) === '--json';
  if (json) args.pop();
  let stage = 'input';
  try {
    if ((action === 'verify' || (action === 'status' && json)) && args.length <= 1) {
      stage = 'verification';
      const result = verify(args[0]);
      console.log(JSON.stringify(result));
      if (result.outcome !== 'verified') process.exitCode = 1;
    } else if (action === 'status' && args.length <= 1) status(args[0]);
    else if (action === 'plan' && !args.length) {
      stage = 'plan';
      plan(json);
    } else if (action === 'queue' && args.length === 2) {
      stage = 'queue';
      await queue(args[0], args[1], json);
    } else
      throw Error(
        'Choose plan, queue <current-id> <proposed-id>, verify [build-id] or status [build-id].'
      );
  } catch (error) {
    if (json || action === 'verify') console.log(JSON.stringify({ outcome: 'failed', stage }));
    else console.error(error.message);
    process.exitCode = 1;
  }
}
