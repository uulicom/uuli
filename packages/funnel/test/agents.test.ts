// How the agents scanner counts sessions and their hours, from file dates only. Every session
// file is an empty fixture in a temp home; no session is ever opened.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Missed } from '@uuli/contract';
import { agentSessions, agentsScanner } from '../src/scanners/agents.ts';
import { NO_CHMOD_DENY, ctxFor, tempHome } from './helpers.ts';

const NOW = new Date('2026-11-18T12:00:00Z');
// Local times, so the hours below are the same in any time zone.
const STARTED = new Date(2026, 10, 16, 9);
const LAST_WRITTEN = new Date(2026, 10, 16, 12);
let home: string;
let cleanup: () => void;
const locked: string[] = [];

/**
 * A session file made at STARTED and last written at LAST_WRITTEN. On the Mac, setting a file's
 * modified time before its creation time moves the creation time back too, so the file is dated
 * back first, then forward.
 */
function session(path: string) {
  writeFileSync(path, '');
  utimesSync(path, STARTED, STARTED);
  utimesSync(path, LAST_WRITTEN, LAST_WRITTEN);
}

before(() => {
  ({ home, cleanup } = tempHome());
  const enc = home.replace(/[/\\:.]/g, '-');
  const project = join(home, '.claude', 'projects', `${enc}-code-kiln`);
  mkdirSync(project, { recursive: true });
  for (let i = 0; i < 5; i++) session(join(project, `s${i}.jsonl`));
  // A project folder and a whole profile that cannot be listed.
  const sealed = join(home, '.claude', 'projects', `${enc}-code-sealed`);
  const profile = join(home, '.claude-locked', 'projects');
  for (const dir of [sealed, profile]) {
    mkdirSync(dir, { recursive: true });
    if (!NO_CHMOD_DENY) chmodSync(dir, 0o000);
    locked.push(dir);
  }
});

after(() => {
  if (!NO_CHMOD_DENY) for (const dir of locked) chmodSync(dir, 0o755);
  cleanup();
});

test('agent sessions are counted once, as the total, never again by project', async () => {
  const items = await agentsScanner.run(ctxFor(home, [], NOW));
  const projects = items.filter((i) => i.kind === 'agent-project');
  assert.equal(
    projects.reduce((n, i) => n + Number(i.facts?.sessions30d ?? 0), 0),
    5
  );
  assert.equal(items.find((i) => i.key === 'claude-code')?.facts?.sessions30d, 5);
  assert.equal(agentSessions(items), 5);
  assert.equal(agentsScanner.summarize?.(items), 'Counted 5 agent sessions');
});

test(
  'the busiest hour for agent sessions is when they start, not when they were last written',
  { skip: process.platform === 'darwin' ? false : 'a file is dated back this way on the Mac' },
  async () => {
    const probe = join(home, 'probe.jsonl');
    session(probe);
    assert.equal(statSync(probe).birthtimeMs, STARTED.getTime(), 'the fixture sets the start');
    const items = await agentsScanner.run(ctxFor(home, [], NOW));
    const hours = items.find((i) => i.key === 'agent-hours');
    assert.equal(hours?.facts?.h09, 5);
    assert.equal(hours?.facts?.h12, 0);
    assert.equal(hours?.text, 'Your 5 AI agent sessions in 30 days peak at 09:00.');
  }
);

test(
  'a sessions folder that cannot be listed is named as not read',
  { skip: NO_CHMOD_DENY },
  async () => {
    const missed: Missed[] = [];
    const ctx = {
      ...ctxFor(home, [], NOW),
      missed: (part: string, why: Missed['why']) => missed.push({ part, why })
    };
    await agentsScanner.run(ctx);
    const enc = home.replace(/[/\\:.]/g, '-');
    assert.deepEqual(
      missed.sort((a, b) => a.part.localeCompare(b.part)),
      [
        { part: join('~', '.claude-locked', 'projects'), why: 'denied' },
        { part: join('~', '.claude', 'projects', `${enc}-code-sealed`), why: 'denied' }
      ].sort((a, b) => a.part.localeCompare(b.part))
    );
  }
);
