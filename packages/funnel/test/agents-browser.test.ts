import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, readdirSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { agentsScanner } from '../src/scanners/agents.ts';
import { BROWSERS, browserScanner } from '../src/scanners/browser.ts';
import type { Missed } from '@uuli/contract';
import { NO_CHMOD_DENY, ctxFor, sqlite, tempHome } from './helpers.ts';

const NOW = new Date('2026-11-18T12:00:00Z');
const DAY = 86_400_000;
let home: string;
let cleanup: () => void;

function touch(path: string, when: Date, body = '') {
  writeFileSync(path, body);
  utimesSync(path, when, when);
}

before(() => {
  ({ home, cleanup } = tempHome());
  const recent = new Date(NOW.getTime() - 2 * DAY);
  const stale = new Date(NOW.getTime() - 40 * DAY);
  // How Claude Code names a project folder: "/" and "." as "-", and on Windows "\" and ":" too.
  const enc = home.replace(/[/\\:.]/g, '-');

  // Two Claude profiles; the same project in both, plus a worktree of it.
  for (const profile of ['.claude', '.claude-work']) {
    const project = join(home, profile, 'projects', `${enc}-code-tidewick-repositories-platform`);
    mkdirSync(join(project, 'abc', 'subagents'), { recursive: true });
    touch(join(project, 's1.jsonl'), recent);
    touch(join(project, 'old.jsonl'), stale);
    touch(join(project, 'abc', 'subagents', 'agent-1.jsonl'), recent);
    // A memory folder is never listed, and an unreadable session proves no file is opened.
    mkdirSync(join(project, 'memory'));
    touch(join(project, 'memory', 'notes.jsonl'), recent);
    chmodSync(join(project, 's1.jsonl'), 0o000);
  }
  const worktree = join(
    home,
    '.claude',
    'projects',
    `${enc}-code-tidewick-repositories-platform--claude-worktrees-feature`
  );
  mkdirSync(worktree, { recursive: true });
  touch(join(worktree, 'w.jsonl'), recent);

  const codex = join(home, '.codex', 'sessions', '2026', '11', '16');
  mkdirSync(codex, { recursive: true });
  touch(join(codex, 'rollout-1.jsonl'), recent);
  touch(join(codex, 'rollout-2.jsonl'), stale);
  mkdirSync(join(home, '.codex', 'memories'));
  touch(join(home, '.codex', 'memories', 'm.jsonl'), recent);

  // A Chromium history database with three visits in 30 days, in two different minutes, and
  // one older.
  const userData = BROWSERS.find((b) => b.id === 'chrome')?.chromium;
  assert.ok(userData, 'Chrome is read on this system');
  const chrome = join(home, userData, 'Default');
  mkdirSync(chrome, { recursive: true });
  const t = (d: Date) => (Math.floor(d.getTime() / 1000) + 11_644_473_600) * 1_000_000;
  const sql = [
    'create table urls (id integer primary key, url text);',
    'create table visits (id integer primary key, url integer, visit_time integer, visit_duration integer);',
    "insert into urls values (1, 'https://admin.bakervy.com/x?secret=1'), (2, 'https://www.github.com/a'), (3, 'chrome://settings');",
    `insert into visits (url, visit_time) values (1, ${t(recent)}), (1, ${t(new Date(recent.getTime() + 5 * 60_000))}), (2, ${t(recent)}), (2, ${t(stale)}), (3, ${t(recent)});`
  ].join('\n');
  sqlite(join(chrome, 'History'), sql);
});

after(() => cleanup());

test('agents scanner counts sessions by file dates and never lists memory', async () => {
  const items = await agentsScanner.run(ctxFor(home, [], NOW));
  const project = items.find((i) => i.kind === 'agent-project');
  assert.ok(project);
  assert.equal(project.label, 'tidewick');
  assert.deepEqual(project.tokens, ['tidewick']);
  // s1 in both profiles plus the worktree session; old.jsonl is past 30 days.
  assert.equal(project.facts?.sessions30d, 3);
  assert.equal(project.facts?.subagents30d, 2);
  assert.equal(project.facts?.profiles, 2);
  assert.equal(items.filter((i) => i.kind === 'agent-project').length, 1);

  const claude = items.find((i) => i.key === 'claude-code');
  assert.equal(claude?.facts?.sessions30d, 3);
  const codex = items.find((i) => i.key === 'codex');
  assert.equal(codex?.facts?.sessions30d, 1);

  const hours = items.find((i) => i.kind === 'rhythm');
  assert.equal(hours?.source, 'agents');
  assert.equal(hours?.weight, 4);
});

test('browser scanner reads top domains from a copy and deletes it', async () => {
  const before = readdirSync(tmpdir()).filter((n) => n.startsWith('uuli-history-')).length;
  const items = await browserScanner.run(ctxFor(home, [], NOW));
  const after = readdirSync(tmpdir()).filter((n) => n.startsWith('uuli-history-')).length;
  assert.equal(after, before, 'the temp copy is gone');

  const browser = items.find((i) => i.kind === 'browser');
  assert.equal(browser?.key, 'chrome');
  // Active minutes: three visits fell in two minutes.
  assert.equal(browser?.facts?.minutes30d, 2);

  const domains = items.filter((i) => i.kind === 'domain');
  assert.deepEqual(
    domains.map((d) => [d.key, d.weight, d.tokens]),
    [
      ['admin.bakervy.com', 2, ['bakervy']],
      ['github.com', 1, ['github']]
    ]
  );
  for (const d of domains) assert.ok(!d.text.includes('secret'), 'never a full URL');
});

test(
  'a Claude profile whose projects cannot be listed is named as missed; one without them is not',
  { skip: NO_CHMOD_DENY },
  async () => {
    const t = tempHome();
    const shut = join(t.home, '.claude', 'projects');
    mkdirSync(shut, { recursive: true });
    mkdirSync(join(t.home, '.claude-work'));
    chmodSync(shut, 0o000);
    try {
      const missed: Missed[] = [];
      await agentsScanner.run({
        ...ctxFor(t.home, [], NOW),
        missed: (part, why) => missed.push({ part, why })
      });
      assert.deepEqual(missed, [{ part: join('~', '.claude', 'projects'), why: 'denied' }]);
    } finally {
      chmodSync(shut, 0o755);
      t.cleanup();
    }
  }
);
