import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Missed, RawItem, ScanProgress } from '@uuli/contract';
import { decide } from '../src/guard.ts';
import { rulesFor } from '../src/rules.ts';
import { runScan } from '../src/scan.ts';
import { findGit, findRepos, gitScanner, repoLabel } from '../src/scanners/git.ts';
import { ScanSkipped } from '../src/types.ts';
import { NO_CHMOD_DENY, cloudCheckFails, ctxFor, tempHome } from './helpers.ts';

const NOW = new Date('2026-11-18T12:00:00Z');
const DAY = 86_400_000;
let home: string;
let cleanup: () => void;
let git: string;
const env = (): NodeJS.ProcessEnv => {
  const e: NodeJS.ProcessEnv = { ...process.env, HOME: home, GIT_CONFIG_NOSYSTEM: '1' };
  delete e.XDG_CONFIG_HOME;
  delete e.GIT_CONFIG_GLOBAL;
  return e;
};
const sh = (cwd: string, args: string[], extra: NodeJS.ProcessEnv = {}) =>
  execFileSync(git, args, { cwd, env: { ...env(), ...extra }, stdio: 'pipe' }).toString();

const as = (when: Date, who = 'Test Author', email = 'test@example.com'): NodeJS.ProcessEnv => {
  const date = when.toISOString();
  return {
    GIT_AUTHOR_NAME: who,
    GIT_AUTHOR_EMAIL: email,
    GIT_COMMITTER_NAME: who,
    GIT_COMMITTER_EMAIL: email,
    GIT_AUTHOR_DATE: date,
    GIT_COMMITTER_DATE: date
  };
};

function commit(
  repo: string,
  file: string,
  when: Date,
  who = 'Test Author',
  email = 'test@example.com',
  message = file
) {
  mkdirSync(dirname(join(repo, file)), { recursive: true });
  writeFileSync(join(repo, file), file);
  sh(repo, ['add', file]);
  sh(repo, ['commit', '-q', '-m', message], as(when, who, email));
}

function initRepo(path: string): string {
  mkdirSync(path, { recursive: true });
  sh(path, ['init', '-q', '-b', 'main']);
  // Git's own upkeep off, so no git process still writes in the home once the setup is done.
  sh(path, ['config', 'maintenance.auto', 'false']);
  sh(path, ['config', 'gc.auto', '0']);
  return path;
}

const repoNamed = (items: RawItem[], label: string) =>
  items.find((i) => i.kind === 'repo' && i.label === label);

const times = [NOW.getTime() - 1 * DAY, NOW.getTime() - 2 * DAY - 3_600_000];

before(async () => {
  ({ home, cleanup } = tempHome());
  const found = await findGit();
  assert.ok(found, 'git must be installed to run these tests');
  git = found;
  process.env.XDG_CONFIG_HOME = join(home, '.config');
  writeFileSync(
    join(home, '.gitconfig'),
    '[user]\n\tname = Test Author\n\temail = test@example.com\n[commit]\n\tgpgsign = false\n'
  );
  const code = join(home, 'code');
  const alpha = initRepo(join(code, 'alpha', 'repositories', 'platform'));
  commit(alpha, 'old', new Date(NOW.getTime() - 120 * DAY));
  commit(alpha, 'a2', new Date(times[1]));
  commit(alpha, 'a1', new Date(times[0]));
  commit(alpha, 'theirs', new Date(times[0]), 'Someone Else', 'else@example.com');
  // A clone shares every hash, so the rhythm must not count them twice.
  sh(code, ['clone', '-q', alpha, join(code, 'alpha-copy')]);
  initRepo(join(code, 'node_modules', 'skipped'));
  initRepo(join(code, '.claude', 'worktrees', 'skipped'));
  initRepo(join(code, 'a', 'b', 'c', 'd', 'too-deep'));
  const quiet = initRepo(join(code, 'quiet'));
  commit(quiet, 'q', new Date(NOW.getTime() - 200 * DAY));
  // Its own folder, so the counts above stay as they are. At local noon on two days, so the days
  // the scanner names are those two in any time zone.
  const spans = initRepo(join(home, 'spans', 'kiln'));
  commit(spans, 's1', new Date(2026, 10, 13, 12));
  commit(spans, 's2', new Date(2026, 10, 17, 12));

  // Whose commit is yours, one repo each.
  const who = join(home, 'who');
  const stashed = initRepo(join(who, 'stashed'));
  commit(stashed, 't1', new Date(times[1]));
  commit(stashed, 't2', new Date(times[0]));
  writeFileSync(join(stashed, 't1'), 'set aside\nfor later\n');
  sh(stashed, ['add', 't1']);
  sh(stashed, ['stash', '-q'], as(new Date(times[0])));
  const work = initRepo(join(who, 'atelier'));
  sh(work, ['config', 'user.email', 'work@example.org']);
  commit(work, 'w1', new Date(times[0]), 'Work Self', 'work@example.org');
  const namesake = initRepo(join(who, 'namesake'));
  commit(namesake, 'n1', new Date(times[0]), 'Test Author', 'test@elsewhere.example');
  const hidden = initRepo(join(who, 'hidden-email'));
  commit(hidden, 'h1', new Date(times[0]), 'Test Author', '123+test@users.noreply.github.com');

  // Two repos for the door: ember has 3 of your commits, harbor/secrets 2, whose name the secrets
  // check holds.
  const door = join(home, 'door');
  const ember = initRepo(join(door, 'ember'));
  for (const [i, m] of ['Light the kiln', 'Glaze the pots', 'Fire it again'].entries())
    commit(ember, `src/e${i}`, new Date(times[0] - i * DAY), undefined, undefined, m);
  const secrets = initRepo(join(door, 'harbor', 'secrets'));
  for (const [i, m] of ['Tidy the numbers', 'Close the quarter'].entries())
    commit(secrets, `ledger/v${i}`, new Date(times[1] - i * DAY), undefined, undefined, m);
});

after(() => {
  delete process.env.XDG_CONFIG_HOME;
  cleanup();
});

test('findRepos finds repos five levels down and skips hidden, node_modules and deeper', async () => {
  const { repos, rootStatus } = await findRepos(join(home, 'code'));
  assert.equal(rootStatus, 'ok');
  const names = repos.map((r) => r.slice(home.length)).sort();
  assert.deepEqual(names, [
    join('/code', 'alpha-copy'),
    join('/code', 'alpha', 'repositories', 'platform'),
    join('/code', 'quiet')
  ]);
});

test('repoLabel uses the nearest meaningful folder', () => {
  assert.equal(repoLabel('/h/code/alpha/repositories/platform', '/h/code'), 'alpha');
  assert.equal(repoLabel('/h/code/quiet', '/h/code'), 'quiet');
});

test('git scanner counts your commits per repo and a deduped rhythm', async () => {
  const items = await gitScanner.run(ctxFor(home, [join(home, 'code')], NOW));
  const alpha = items.find((i) => i.key === join('~', 'code', 'alpha', 'repositories', 'platform'));
  assert.ok(alpha);
  assert.equal(alpha.kind, 'repo');
  assert.equal(alpha.label, 'alpha');
  assert.equal(alpha.weight, 2);
  assert.equal(alpha.facts?.commits90d, 2);
  assert.deepEqual(alpha.tokens, ['alpha']);
  assert.ok(!alpha.text.includes(home), 'text never holds an absolute path');

  // A clone shares the first commit, so it is the same repo: one item, named after its source.
  assert.equal(
    items.find((i) => i.key === join('~', 'code', 'alpha-copy')),
    undefined,
    'no separate copy item'
  );
  assert.equal(alpha.facts?.linesAdded90d, 2, 'a commit both copies hold counts its lines once');

  const quiet = items.find((i) => i.key === join('~', 'code', 'quiet'));
  assert.equal(quiet?.weight, 0);
  assert.equal(quiet?.facts?.lastCommit !== null, true);

  const hours = items.find((i) => i.key === `git-hours:${alpha.key}`);
  assert.equal(hours?.source, 'git');
  assert.equal(hours?.kind, 'rhythm');
  assert.equal(hours?.weight, 2, 'two unique commits across both copies');
  const expected: Record<string, number> = {};
  for (const t of times) {
    const k = `h${String(new Date(t).getHours()).padStart(2, '0')}`;
    expected[k] = (expected[k] ?? 0) + 1;
  }
  for (const [k, n] of Object.entries(expected)) assert.equal(hours?.facts?.[k], n);
  assert.equal(Object.keys(hours?.facts ?? {}).length, 24);

  const days = items.find((i) => i.key === `git-weekdays:${alpha.key}`);
  const total = Object.values(days?.facts ?? {}).reduce((s: number, v) => s + Number(v), 0);
  assert.equal(total, 2);
  assert.deepEqual(Object.keys(days?.facts ?? {}), [
    'Mon',
    'Tue',
    'Wed',
    'Thu',
    'Fri',
    'Sat',
    'Sun'
  ]);
});

test("a repo's first activity is your first commit ever, before the 90 days", async () => {
  const items = await gitScanner.run(ctxFor(home, [join(home, 'code')], NOW));
  const alpha = repoNamed(items, 'alpha');
  assert.equal(alpha?.firstAt, new Date(NOW.getTime() - 120 * DAY).toISOString());
  assert.equal(
    repoNamed(items, 'quiet')?.firstAt,
    new Date(NOW.getTime() - 200 * DAY).toISOString()
  );
});

test('git scanner skips when no picked folder can be read', async () => {
  await assert.rejects(gitScanner.run(ctxFor(home, [join(home, 'missing')], NOW)), ScanSkipped);
});

test('git scanner says so when the picked folder does not exist', async () => {
  await assert.rejects(gitScanner.run(ctxFor(home, [join(home, 'missing')], NOW)), {
    message: 'The picked folder does not exist'
  });
});

/** Packs a repo's history with `git repack` and answers the pack files it wrote. */
function packFiles(repo: string): string[] {
  sh(repo, ['repack', '-q', '-a', '-d']);
  const dir = join(repo, '.git', 'objects', 'pack');
  return readdirSync(dir)
    .filter((n) => /\.(pack|idx)$/.test(n))
    .map((n) => join(dir, n));
}

test('a repo whose pack file is kept only in the cloud is never run, on any system', async () => {
  const packed = join(home, 'packed');
  for (const name of ['here', 'online-pack'])
    commit(initRepo(join(packed, name)), 'work', new Date(times[0]));
  const packs = packFiles(join(packed, 'online-pack'));
  const pack = packs.find((p) => p.endsWith('.pack'));
  assert.ok(pack, 'git repack wrote a pack file');
  const asked: string[] = [];
  const { repos, cloud } = await findRepos(packed, undefined, async (paths) => {
    asked.push(...paths);
    return new Set(paths.filter((p) => p === pack));
  });
  for (const p of packs) assert.ok(asked.includes(p), `the check was asked about ${p}`);
  assert.deepEqual(repos, [join(packed, 'here')]);
  assert.equal(cloud, 1);
});

test(
  'a repo whose HEAD, index or pack file is kept only in the cloud is never run, and the log counts it',
  // Windows' own offline mark stands in for OneDrive's online-only one; both make the
  // platform's cloud check answer yes, read through Windows itself.
  { skip: process.platform === 'win32' ? false : 'online-only files are a Windows mark' },
  async () => {
    const synced = join(home, 'synced');
    for (const name of ['here', 'online-head', 'online-index', 'online-pack'])
      commit(initRepo(join(synced, name)), 'work', new Date(times[0]));
    const attrib = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'attrib.exe');
    execFileSync(attrib, ['+O', join(synced, 'online-head', '.git', 'HEAD')]);
    execFileSync(attrib, ['+O', join(synced, 'online-index', '.git', 'index')]);
    const pack = packFiles(join(synced, 'online-pack')).find((p) => p.endsWith('.pack'));
    assert.ok(pack, 'git repack wrote a pack file');
    execFileSync(attrib, ['+O', pack]);

    const { repos, cloud } = await findRepos(synced);
    assert.deepEqual(repos, [join(synced, 'here')]);
    assert.equal(cloud, 3);

    const lines: string[] = [];
    const ctx = { ...ctxFor(home, [synced], NOW), log: (m: string) => lines.push(m) };
    const items = await gitScanner.run(ctx);
    assert.deepEqual(
      items.filter((i) => i.kind === 'repo').map((i) => i.label),
      ['here']
    );
    assert.ok(lines.includes('3 repos kept only in the cloud were not read'), lines.join('\n'));
  }
);

test('when the cloud check cannot run, no repo is read and the log says the check failed', async () => {
  const lines: string[] = [];
  const found = await findRepos(join(home, 'code'), (m) => lines.push(m), cloudCheckFails);
  assert.equal(found.checkFailed, true, 'the scan names the folder as not read');
  assert.deepEqual(found.repos, []);
  assert.equal(found.cloud, 0);
  assert.ok(
    lines.some((l) =>
      /^Could not check which repos are kept only in the cloud, so \d+ were not read$/.test(l)
    ),
    lines.join('\n')
  );
  assert.ok(!lines.some((l) => l.includes('repos kept only in the cloud were not read')));
});

test("a repo's commit count names its first and last commit", async () => {
  const items = await gitScanner.run(ctxFor(home, [join(home, 'spans')], NOW));
  const kiln = items.find((i) => i.kind === 'repo' && i.label === 'kiln');
  assert.ok(kiln);
  assert.equal(kiln.facts?.firstCommit, '2026-11-13');
  assert.equal(kiln.facts?.lastCommit, '2026-11-17');
  assert.deepEqual(Object.keys(kiln.facts ?? {}).slice(0, 3), [
    'commits90d',
    'firstCommit',
    'lastCommit'
  ]);
  assert.equal(
    kiln.text,
    'kiln: 2 commits by you from 2026-11-13 to 2026-11-17, 2 lines changed, most in s1, s2.'
  );
});

test('the commit rhythm names the span', async () => {
  const items = await gitScanner.run(ctxFor(home, [join(home, 'spans')], NOW));
  const kiln = join('~', 'spans', 'kiln');
  const hours = items.find((i) => i.key === `git-hours:${kiln}`);
  const days = items.find((i) => i.key === `git-weekdays:${kiln}`);
  assert.equal(hours?.label, 'Commit hours in kiln, most in s1, s2');
  assert.match(
    hours?.text ?? '',
    /^Your 2 commits from 2026-11-13 to 2026-11-17 peak at \d{2}:00\.$/
  );
  assert.match(days?.text ?? '', /^Your commits from 2026-11-13 to 2026-11-17 peak on \w{3}\.$/);
});

test('one commit reads "1 commit" in the repo line and the rhythm line', async () => {
  const items = await gitScanner.run(ctxFor(home, [join(home, 'who')], NOW));
  assert.match(repoNamed(items, 'atelier')?.text ?? '', /^atelier: 1 commit by you from /);
  const hours = items.find((i) => i.key === `git-hours:${join('~', 'who', 'atelier')}`);
  assert.match(hours?.text ?? '', /^Your 1 commit from [\d-]+ to [\d-]+ peak at \d{2}:00\.$/);
});

test('a stash adds no commits and no lines', async () => {
  const items = await gitScanner.run(ctxFor(home, [join(home, 'who')], NOW));
  const stashed = repoNamed(items, 'stashed');
  assert.equal(stashed?.facts?.commits90d, 2);
  assert.equal(stashed?.facts?.linesAdded90d, 2);
});

test("a commit is yours by the repo's own email", async () => {
  const items = await gitScanner.run(ctxFor(home, [join(home, 'who')], NOW));
  assert.equal(repoNamed(items, 'atelier')?.facts?.commits90d, 1);
});

test('a commit under your name from another real email is a namesake, not yours', async () => {
  const items = await gitScanner.run(ctxFor(home, [join(home, 'who')], NOW));
  assert.equal(repoNamed(items, 'namesake')?.facts?.commits90d, 0);
});

test('a commit under your name from a no-reply email is yours', async () => {
  const items = await gitScanner.run(ctxFor(home, [join(home, 'who')], NOW));
  assert.equal(repoNamed(items, 'hidden-email')?.facts?.commits90d, 1);
});

test('a repo git cannot read is named as not read, so the scan is partial', async () => {
  const bad = join(home, 'broken', 'bad', '.git');
  mkdirSync(bad, { recursive: true });
  writeFileSync(join(bad, 'HEAD'), 'garbage\n');
  const seen: ScanProgress[] = [];
  const items = await runScan(
    { sources: { git: true }, folders: [join(home, 'broken')] },
    (p) => seen.push(p),
    { home, now: NOW }
  );
  const end = seen.find((p) => p.source === 'git' && p.phase !== 'start');
  assert.equal(end?.phase, 'partial');
  assert.deepEqual(end?.missed, [{ part: join('~', 'broken', 'bad'), why: 'unreadable' }]);
  assert.equal(repoNamed(items, 'bad'), undefined, 'no "no commits by you" for a repo not read');
});

test('a repo the door hides takes its commit rhythm with it', async () => {
  const items = await gitScanner.run(ctxFor(home, [join(home, 'door')], NOW));
  const rules = rulesFor('say', []);
  for (const kind of ['git-hours', 'git-weekdays']) {
    const kept = items.filter((i) => i.key.startsWith(kind) && decide(i, rules).action === 'keep');
    assert.equal(
      kept.reduce((sum, i) => sum + i.weight, 0),
      3,
      `${kind} counts only ember's commits`
    );
  }
});

test("a repo the secrets check holds by its name hides each of the repo's commits", async () => {
  const items = await gitScanner.run(ctxFor(home, [join(home, 'door')], NOW));
  const commitsOf = (label: string) =>
    items.filter((i) => i.kind === 'commit' && i.facts?.repo === label);
  assert.equal(commitsOf('secrets').length, 2);
  assert.equal(commitsOf('ember').length, 3);
  for (const c of commitsOf('secrets'))
    assert.deepEqual(c.tokens, repoNamed(items, 'secrets')?.tokens);
  const rules = rulesFor('say', []);
  const repo = repoNamed(items, 'secrets');
  assert.ok(repo);
  assert.equal(decide(repo, rules).action, 'hide');
  for (const c of commitsOf('secrets')) assert.equal(decide(c, rules).action, 'hide');
  for (const c of commitsOf('ember')) assert.equal(decide(c, rules).action, 'keep');
});

test(
  'a folder git cannot list and a repo whose history cannot be read are named as missed',
  { skip: NO_CHMOD_DENY },
  async () => {
    const gaps = join(home, 'gaps');
    commit(initRepo(join(gaps, 'kiln')), 'k', new Date(times[0]));
    // A .git folder git does not take for a repo: its log fails.
    mkdirSync(join(gaps, 'broken', '.git'), { recursive: true });
    const shut = join(gaps, 'shut');
    mkdirSync(shut);
    chmodSync(shut, 0o000);
    try {
      const missed: Missed[] = [];
      const items = await gitScanner.run({
        ...ctxFor(home, [gaps], NOW),
        missed: (part, why) => missed.push({ part, why })
      });
      assert.deepEqual(
        missed.sort((a, b) => a.part.localeCompare(b.part)),
        [
          { part: join('~', 'gaps', 'broken'), why: 'unreadable' },
          { part: join('~', 'gaps', 'shut'), why: 'denied' }
        ]
      );
      assert.equal(items.find((i) => i.key === join('~', 'gaps', 'kiln'))?.facts?.commits90d, 1);
    } finally {
      chmodSync(shut, 0o755);
    }
  }
);

test(
  'a folder or repo that two picked folders both hold is named as missed once',
  { skip: NO_CHMOD_DENY },
  async () => {
    const outer = join(home, 'twice');
    const inner = join(outer, 'inner');
    mkdirSync(join(inner, 'broken', '.git'), { recursive: true });
    const shut = join(inner, 'shut');
    mkdirSync(shut);
    chmodSync(shut, 0o000);
    try {
      const missed: Missed[] = [];
      await gitScanner.run({
        ...ctxFor(home, [outer, inner], NOW),
        missed: (part, why) => missed.push({ part, why })
      });
      assert.deepEqual(
        missed.sort((a, b) => a.part.localeCompare(b.part)),
        [
          { part: join('~', 'twice', 'inner', 'broken'), why: 'unreadable' },
          { part: join('~', 'twice', 'inner', 'shut'), why: 'denied' }
        ]
      );
    } finally {
      chmodSync(shut, 0o755);
    }
  }
);
