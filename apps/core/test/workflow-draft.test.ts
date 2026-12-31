import { mkdirSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { fakeCli } from './fake-cli.ts';
import { useThrowawayHome } from './home.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { workflowDraft } from '../src/lib/server/workflows/draft.ts';

const team = [
  { id: 'writer', role: 'pm' },
  { id: 'coder', role: 'build' }
] as const;
const plan = {
  name: 'Make a feature',
  steps: [
    { title: 'Brief', agent: 0, goal: 'Write a brief', wait: true },
    { title: 'Build', agent: 1, goal: 'Implement the change', wait: false },
    { title: 'Check', agent: 0, goal: 'Check against the brief', wait: false }
  ]
};
test('suggested steps reference the selected team and always stop at the end', () => {
  const draft = workflowDraft(plan, [...team]);
  assert.ok(draft);
  assert.deepEqual(
    draft.stages.map((s) => [s.agentId, s.role, s.gate, s.workspace.mode]),
    [
      ['writer', 'pm', 'pause', 'new_worktree'],
      ['coder', 'build', 'auto', 'shared_worktree'],
      ['writer', 'pm', 'pause', 'shared_worktree']
    ]
  );
  assert.equal(new Set(draft.stages.map((s) => s.id)).size, 3);
});
test('drafting rejects invented agents, extra actions and unusable plans', () => {
  for (const override of [
    { agent: 99 },
    { agent: -1 },
    { agent: 0.5 },
    { goal: ' ' },
    { targetOverride: { mode: 'auto' } },
    { workspace: { targetRef: 'main' } }
  ]) {
    assert.equal(
      workflowDraft({ ...plan, steps: [{ ...plan.steps[0], ...override }] }, [...team]),
      undefined
    );
  }
  for (const invalid of [
    { ...plan, launch: true },
    { ...plan, steps: [] },
    { ...plan, steps: Array(21).fill(plan.steps[0]) }
  ]) {
    assert.equal(workflowDraft(invalid, [...team]), undefined);
  }
});

useThrowawayHome('workflow-draft', { scan: true, tmp: true });
test('drafting sends only the task and team labels and neither persists nor launches a workflow', async (t) => {
  const home = process.env.UULI_SCAN_HOME!;
  const bin = join(home, 'bin');
  const profileDir = join(home, '.codex');
  mkdirSync(bin);
  mkdirSync(profileDir);
  writeFileSync(join(bin, 'codex'), '', { mode: 0o700 });
  writeFileSync(join(profileDir, 'config.toml'), 'model = "example"');
  process.env.PATH = bin + delimiter + process.env.PATH;
  process.env.UULI_APP = '1';
  const { useCliRunner } = await import('../src/lib/server/ai/run.ts');
  const { idOf } = await import('../src/lib/server/chat-models.ts');
  const { memory } = await import('@uuli/memory');
  const { POST } = await import('../src/routes/api/agents/draft/+server.ts');
  const agent = { cli: 'codex' as const, profileDir };
  const access = { agent, sources: {}, folders: [], aiReadsText: true };
  const mem = await memory();
  await mem.setSetting('access', access);
  const body = {
    profile: idOf(agent),
    prompt: 'Build an orchard',
    folder: '',
    agentIds: ['builtin-pm', 'builtin-builder']
  };
  const generate = (input: unknown) =>
    POST({
      request: new Request('http://localhost/api/agents/draft', {
        method: 'POST',
        body: JSON.stringify(input)
      })
    } as Parameters<typeof POST>[0]);
  const fake = fakeCli(() => ({ value: plan }));
  useCliRunner(fake.runner);
  t.after(() => useCliRunner(null));
  const response = await generate(body);
  const output = await response.json();
  assert.equal(output.name, plan.name);
  assert.equal(output.stages[1].agentId, 'builtin-builder');
  assert.equal(fake.runs.length, 1);
  assert.match(fake.runs[0].input, /Build an orchard/);
  assert.match(fake.runs[0].input, /Mira/);
  assert.match(fake.runs[0].input, /what that worker owns.*what it hands off and where it stops/);
  assert.doesNotMatch(
    fake.runs[0].input,
    /Follow project rules|builtin-builder|Ask about the user journey/
  );
  const [row] = await mem.egress({ limit: 1 });
  assert.equal(row.tools, false);
  assert.equal(row.ok, true);
  for (const table of ['workflow_runs', 'workflows']) {
    assert.equal((await mem.db.query('select 1 from ' + table)).rows.length, 0);
  }
  await assert.rejects(generate({ ...body, launch: true }), { status: 400 });
  await assert.rejects(generate({ ...body, agentIds: ['not-visible'] }), { status: 409 });
  const echo = fakeCli(() => ({
    value: { name: 'Orchard', steps: [{ ...plan.steps[0], goal: '  Build  an orchard.  ' }] }
  }));
  useCliRunner(echo.runner);
  await assert.rejects(generate({ ...body, prompt: '  Build an orchard\n' }), { status: 422 });
  assert.equal(echo.runs.length, 1);
  await mem.setSetting('access', { ...access, privateMode: true });
  await assert.rejects(generate(body), { status: 403 });
  assert.equal(echo.runs.length, 1);
});
