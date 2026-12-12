// Commits an AI agent made with the user are still theirs, but counted apart: the repo says how
// many, the hours are split, and each commit says so. Kept subjects are spread over the weeks, so a
// burst never pushes out the weeks before it. Every repo, name and message is made up.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RawItem } from '@uuli/contract';
import { LOG_FORMAT_OLD, findGit, gitScanner, parseLog } from '../src/scanners/git.ts';
import { aiCoAuthor, aiWrittenCommit, spreadByWeek } from '../src/util/git-commits.ts';
import { ctxFor, tempHome } from './helpers.ts';

const NOW = new Date('2026-11-18T12:00:00Z');
const DAY = 86_400_000;
let home: string;
let cleanup: () => void;
let git: string;
let items: RawItem[];

/** A local time `days` back at `hour`, so the hour buckets agree in any time zone. */
const at = (days: number, hour: number) => {
  const d = new Date(NOW.getTime() - days * DAY);
  d.setHours(hour, 0, 0, 0);
  return d;
};

function commit(repo: string, file: string, when: Date, message: string) {
  writeFileSync(join(repo, file), file);
  const date = when.toISOString();
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: home,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Test Author',
    GIT_AUTHOR_EMAIL: 'test@example.com',
    GIT_COMMITTER_NAME: 'Test Author',
    GIT_COMMITTER_EMAIL: 'test@example.com',
    GIT_AUTHOR_DATE: date,
    GIT_COMMITTER_DATE: date
  };
  delete env.GIT_CONFIG_GLOBAL;
  execFileSync(git, ['add', file], { cwd: repo, env });
  execFileSync(git, ['commit', '-q', '-m', message], { cwd: repo, env });
}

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
  const repo = join(home, 'code', 'lantern');
  mkdirSync(repo, { recursive: true });
  execFileSync(git, ['init', '-q', '-b', 'main'], { cwd: repo });
  execFileSync(git, ['config', 'maintenance.auto', 'false'], { cwd: repo });
  commit(repo, 'a', at(10, 15), 'Sketch the lantern frame');
  commit(repo, 'b', at(9, 1), 'Add the dimmer\n\nCo-Authored-By: Claude <noreply@anthropic.com>');
  commit(repo, 'c', at(8, 2), 'Tidy the wiring\n\nCo-authored-by: Copilot <copilot@example.com>');
  // A person as co-author is still the user's own hours.
  commit(repo, 'd', at(7, 15), 'Paint the shade\n\nCo-authored-by: Sam Reed <sam@example.com>');
  items = await gitScanner.run(ctxFor(home, [join(home, 'code')], NOW));
});

after(() => cleanup());

test('the repo keeps "N commits by you" and says how many were made with an AI agent', () => {
  const repo = items.find((i) => i.kind === 'repo' && i.label === 'lantern');
  assert.ok(repo);
  assert.match(repo.text, /^lantern: 4 commits by you from \S+ to \S+, 2 of them with an AI agent/);
  assert.equal(repo.facts?.commits90d, 4);
  assert.equal(repo.facts?.agentCommits90d, 2);
  assert.equal(repo.weight, 4);
});

test("commit hours are split: the user's own, and those made with an AI agent", () => {
  const own = items.find((i) => i.key.startsWith('git-hours:'));
  const agent = items.find((i) => i.key.startsWith('git-agent-hours:'));
  assert.ok(own && agent);
  assert.equal(own.facts?.h15, 2);
  assert.equal(own.facts?.h01, 0);
  assert.equal(own.facts?.h02, 0);
  assert.equal(agent.facts?.h01, 1);
  assert.equal(agent.facts?.h02, 1);
  assert.equal(agent.facts?.h15, 0);
  assert.match(agent.label, /^Commit hours with an AI agent in lantern/);
  assert.match(agent.text, /^2 commits made with an AI agent .* peak at 0[12]:00\./);
  // Weekdays still count every commit.
  const days = items.find((i) => i.key.startsWith('git-weekdays:'));
  assert.equal(days?.weight, 4);
});

test('each commit made with an AI agent says so; the others do not', () => {
  const commits = items.filter((i) => i.kind === 'commit');
  assert.equal(commits.length, 4);
  const byBody = new Map(commits.map((c) => [c.body, c]));
  assert.equal(byBody.get('Add the dimmer')?.facts?.agent, true);
  assert.match(byBody.get('Add the dimmer')!.text, /, made with an AI agent, in /);
  assert.equal(byBody.get('Tidy the wiring')?.facts?.agent, true);
  assert.equal(byBody.get('Paint the shade')?.facts?.agent, undefined);
  assert.doesNotMatch(byBody.get('Sketch the lantern frame')!.text, /AI agent/);
});

test('a repo with no agent commits has no agent count or agent hours', async () => {
  const plain = join(home, 'plain', 'kettle');
  mkdirSync(plain, { recursive: true });
  execFileSync(git, ['init', '-q', '-b', 'main'], { cwd: plain });
  commit(plain, 'k', at(3, 14), 'Boil it');
  const got = await gitScanner.run(ctxFor(home, [join(home, 'plain')], NOW));
  const repo = got.find((i) => i.kind === 'repo');
  assert.equal('agentCommits90d' in (repo?.facts ?? {}), false);
  assert.doesNotMatch(repo!.text, /AI agent/);
  assert.equal(
    got.some((i) => i.key.startsWith('git-agent-hours:')),
    false
  );
});

test('an AI co-author is told by name; a person is not', () => {
  assert.ok(aiCoAuthor('Claude Code <noreply@anthropic.com>'));
  assert.ok(aiCoAuthor('Codex <codex@openai.com>'));
  assert.ok(!aiCoAuthor('Sam Reed <sam@example.com>'));
  assert.ok(aiWrittenCommit('Fix it\n\nCo-Authored-By: Claude <noreply@anthropic.com>'));
});

test("on git older than 2.22 the whole message is read for the agent's mark", () => {
  assert.match(LOG_FORMAT_OLD, /%B/);
  const out =
    'h1\x1f1763400000\x1fTest Author\x1ftest@example.com\x1fAdd the dimmer\n\nCo-Authored-By: Claude <noreply@anthropic.com>\n\x1d\n' +
    'h2\x1f1763300000\x1fTest Author\x1ftest@example.com\x1fSketch the frame\n\x1d\n';
  const got = parseLog(out, true);
  assert.deepEqual(
    got.map((c) => [c.hash, c.subject, c.agent]),
    [
      ['h1', 'Add the dimmer', true],
      ['h2', 'Sketch the frame', false]
    ]
  );
  const fresh = parseLog(
    'h3\x1f1763400000\x1fA\x1fa@example.com\x1fWire it\x1fSam <s@example.com>\x1eCursor <c@example.com>\n'
  );
  assert.equal(fresh[0].agent, true);
  assert.equal(fresh[0].subject, 'Wire it');
});

test('a burst of commits never pushes out the weeks before it', () => {
  const since = NOW.getTime() - 90 * DAY;
  type C = { at: number; repo: string };
  const list: C[] = [];
  // 3,000 in the last week, and 20 in each of the twelve weeks before it.
  for (let i = 0; i < 3_000; i++) list.push({ at: NOW.getTime() - (i % 6) * DAY - i, repo: 'a' });
  for (let w = 1; w <= 12; w++)
    for (let i = 0; i < 20; i++)
      list.push({ at: NOW.getTime() - (w * 7 + 1) * DAY - i * 60_000, repo: 'b' });
  const kept = spreadByWeek(
    list,
    2_000,
    since,
    (c) => c.at,
    (c) => c.repo
  );
  assert.equal(kept.length, 2_000);
  // Every older commit is kept, and the burst fills what is left.
  assert.equal(kept.filter((c) => c.repo === 'b').length, 240);
  assert.equal(kept.filter((c) => c.repo === 'a').length, 1_760);
  // Newest first.
  assert.ok(kept.every((c, i) => i === 0 || kept[i - 1].at >= c.at));
  // Under the cap, everything is kept.
  assert.equal(
    spreadByWeek(
      list.slice(0, 50),
      2_000,
      since,
      (c) => c.at,
      (c) => c.repo
    ).length,
    50
  );
});

test('two busy weeks share the cap evenly', () => {
  const since = 0;
  const week = 7 * DAY;
  const list = [
    ...Array.from({ length: 900 }, (_, i) => ({ at: week * 2 + i })),
    ...Array.from({ length: 300 }, (_, i) => ({ at: week * 5 + i }))
  ];
  const kept = spreadByWeek(
    list,
    500,
    since,
    (c) => c.at,
    () => 'one'
  );
  assert.equal(kept.filter((c) => c.at < week * 3).length, 250);
  assert.equal(kept.filter((c) => c.at >= week * 5).length, 250);
});
