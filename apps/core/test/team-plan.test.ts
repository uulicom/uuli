import { test } from 'node:test';
import assert from 'node:assert/strict';
import { useThrowawayHome } from './home.ts';
import { ownAxes } from './fake-embed.ts';
import { mkdirSync, readFileSync, writeFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';
import type { Reviewed } from '#lib/server/workflows/chain-schema.ts';
import type { HandoffReceipt } from '@uuli/contract';

const dir = useThrowawayHome('team-plan', { scan: true });
const home = realpathSync(join(dir, 'home'));
process.env.UULI_SCAN_HOME = home;
const { siblings } = await import('#lib/server/workflows/teammates.ts');
const { combine } = await import('#lib/server/workflows/integration.ts');
const { chainStages } = await import('#lib/chats/handoff-plan.ts');
const { stepNumber, pathProblem } = await import('#lib/chats/workflow-paths.ts');
const { listProblem, expand } = await import('#lib/server/workflows/expansion.ts');
const { starters, compile } = await import('#lib/server/workflows/library.ts');
const { starterAgents } = await import('#lib/server/workflows/builtins.ts');

const chain: Reviewed[] = [
  {
    agentId: 'builtin-pm',
    role: 'pm',
    goal: 'Plan the features',
    mode: 'plan',
    workspace: 'new_worktree',
    gate: 'pause',
    path: { after: [] }
  },
  {
    agentId: 'builtin-builder',
    role: 'build',
    goal: 'Build one feature',
    mode: 'ask',
    workspace: 'new_worktree',
    gate: 'auto',
    path: { after: [1], forEach: { max: 5, concurrency: 2 } }
  },
  {
    agentId: 'builtin-architect',
    role: 'plan',
    goal: 'Combine the changes',
    mode: 'ask',
    workspace: 'new_worktree',
    gate: 'auto',
    path: { after: [2], integrate: true }
  },
  {
    agentId: 'builtin-reviewer',
    role: 'review',
    goal: 'Review the integration',
    mode: 'plan',
    workspace: 'shared_worktree',
    gate: 'auto',
    path: { after: [3], filesFrom: 3, revisions: 1 }
  }
];
const items = ['Cart', 'Receipt', 'Address'].map((title) => ({
  title,
  brief: 'Update the ' + title + ' section.'
}));
test('numbers siblings together and validates expansion without accepting extra grants', () => {
  const fixed = starters().find((s) => s.slug === 'parallel-fix')!.stages;
  assert.deepEqual(
    fixed.map((_, i) => stepNumber(fixed, i)),
    ['1', '2a', '2b', '3']
  );
  const stages = chainStages(chain, (id) => id);
  assert.equal(pathProblem(stages), '');
  const agents = starterAgents([{ cli: 'claude', profileId: 'demo', mode: 'plan' }], '2026-01-01');
  const run = { stages: compile(stages, agents) } as import('#lib/server/workflows/engine.ts').Run;
  for (const invalid of [[], [items[0], items[0]], [...items, ...items]]) {
    const receipt = { items: invalid } as HandoffReceipt;
    assert.ok(listProblem(run, 'chain-1', receipt));
    assert.equal(expand(run, run.stages[0], receipt), false);
  }
  const result = { items } as HandoffReceipt;
  assert.equal(expand(run, run.stages[0], result), true);
  assert.equal(expand(run, run.stages[0], result), false);
  assert.deepEqual(
    run.stages.map((_, i) => stepNumber(run.stages, i)),
    ['1', '2a', '2b', '2c', '3', '4']
  );
  assert.deepEqual(siblings(run.stages, run.stages[1].id), []);
  const enabled = run.stages.map((s) => ({ ...s, coordinate: true }));
  assert.deepEqual(siblings(enabled, enabled[1].id), enabled.slice(2, 4));
  assert.deepEqual(siblings(enabled, enabled[4].id), []);
  assert.deepEqual(
    run.stages[4].dependsOn,
    run.stages.slice(1, 4).map((s) => s.id)
  );
  assert.ok(pathProblem(stages.map((s, i) => (i === 1 ? { ...s, dependsOn: ['chain-4'] } : s))));
  assert.ok(
    pathProblem(
      stages.map((s, i) =>
        i === 2 ? { ...s, workspace: { mode: 'shared_worktree', fromStageId: 'chain-2' } } : s
      )
    )
  );
});
test('manual revisions keep issue IDs, isolate assignments and never grant automatic rounds', async () => {
  const { assignments } = await import('#lib/server/workflows/review-return.ts');
  const { revise, canRevise } = await import('#lib/server/workflows/expansion.ts');
  const { receipt } = await import('#lib/server/workflows/receipt.ts');
  const agents = starterAgents([{ cli: 'claude', profileId: 'demo', mode: 'plan' }], '2026-01-01');
  const run = {
    stages: compile(
      chainStages(chain, (id) => id),
      agents
    )
  } as import('#lib/server/workflows/engine.ts').Run;
  expand(run, run.stages[0], receipt('Plan', { items }));
  const review = run.stages.at(-1)!;
  delete review.revisions;
  const [first, second, other] = run.stages.slice(1, 4);
  const result = receipt('Fix the total', {
    outcome: 'findings',
    findings: [
      { id: 'total', owner: first.id, severity: 'blocking', summary: 'Fix the sum', raisedBy: [] },
      { id: 'spec', file: 'test.mjs', severity: 'blocking', summary: 'Add coverage', raisedBy: [] },
      {
        id: 'old',
        severity: 'blocking',
        summary: 'Already fixed',
        raisedBy: [],
        resolution: { status: 'fixed' }
      }
    ]
  });
  assert.equal(canRevise(run, review, result), false);
  result.findings = assignments(
    result,
    'reviewer',
    [
      { id: first.id, files: ['total.mjs'] },
      { id: second.id, files: ['test.mjs'] }
    ],
    'Check rounding'
  );
  revise(run, review, result);
  const [left, right, join, next] = run.stages.slice(-4);
  assert.deepEqual(
    left.issues?.map((f) => f.id),
    ['total']
  );
  assert.deepEqual(
    right.issues?.map((f) => f.id),
    ['spec']
  );
  assert.deepEqual(join.dependsOn, [left.id, right.id, other.id]);
  assert.equal(next.revisions, 0);
  assert.equal(next.workspace.fromStageId, join.id);
});
test('combines separate hunks, preserves identical edits and surfaces conflicting edits', () => {
  const base = 'a\nb\nc\n',
    left = { id: 'a', text: 'A\nb\nc\n' },
    right = { id: 'b', text: 'a\nb\nC\n' };
  assert.equal(combine(base, [left, right]), 'A\nb\nC\n');
  assert.equal(combine(base, [left, left]), left.text);
  assert.match(
    combine(base, [left, { id: 'b', text: 'other\nb\nc\n' }]),
    /<<<<<<< UULI-INPUT a[\s\S]*======= UULI-INPUT b/
  );
  assert.match(combine(null, [left, right]), /UULI-INPUT/);
});
test(
  'one reviewed chat plan expands, integrates real files, revises builders automatically and by request, and posts once',
  { skip: process.platform !== 'darwin' },
  async (t) => {
    const project = join(home, 'Code', 'checkout');
    mkdirSync(project, { recursive: true });
    const file = (folder: string) => join(folder, 'checkout.txt');
    const assignments = [...items, { title: 'Delivery', brief: 'Update delivery.' }];
    const original = assignments.map((i) => i.title).join('\n') + '\n';
    writeFileSync(file(project), original);
    const git = (...args: string[]) =>
      execFileSync(
        'git',
        [
          '-C',
          project,
          '-c',
          'core.hooksPath=/dev/null',
          '-c',
          'commit.gpgsign=false',
          '-c',
          'user.name=Test',
          '-c',
          'user.email=test@example.invalid',
          ...args
        ],
        { env: { ...process.env, HOME: home, GIT_CONFIG_NOSYSTEM: '1' } }
      );
    git('init', '-qb', 'main');
    git('add', 'checkout.txt');
    git('commit', '-qm', 'Fixture');
    const models = await import('@uuli/models');
    models.useEmbedder(ownAxes());
    models.useReactor(async () => null);
    const mem = await (await import('@uuli/memory')).memory();
    const { useCliRunner } = await import('#lib/server/ai/run.ts');
    const { fakeCli } = await import('./fake-cli.ts');
    const { toolThrough } = await import('./tool-notes.ts');
    const { workflowUsage } = await import('#lib/server/ai/ledger.ts');
    const { sessionOf } = await import('#lib/server/live/session.ts');
    const { idOf } = await import('#lib/server/chat-models.ts');
    const { queueIdle } = await import('#lib/server/workflows/runtime.ts');
    const { workers } = await import('#lib/server/workflows/active.ts');
    const { answerHandoff } = await import('#lib/server/workflows/proposals.ts');
    const { permitAsks } = await import('#lib/server/ai/permits.ts');
    const { say, createChat } = await import('#lib/server/chats.ts');
    const bin = join(home, '.local', 'bin');
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, 'claude'), '', { mode: 0o700 });
    const oldPath = process.env.PATH;
    process.env.PATH = bin + ':' + oldPath;
    t.after(() => {
      process.env.PATH = oldPath;
      useCliRunner(null);
      models.useEmbedder(null);
      models.useReactor(null);
    });
    const agent = { cli: 'claude' as const, profileDir: join(home, '.claude') };
    mkdirSync(agent.profileDir, { recursive: true, mode: 0o700 });
    writeFileSync(join(agent.profileDir, 'settings.json'), '{}');
    await mem.setSetting('access', {
      agent,
      liveReads: true,
      liveWrites: true,
      aiReadsText: true,
      sources: {},
      folders: []
    });
    await mem.db.exec("insert into chat_folders(id,name) values('checkout','Checkout')");
    const { developerIdentity } = await import('#lib/server/folder-defaults.ts');
    await mem.setSetting('folder-defaults:checkout', {
      project: '~/Code/checkout',
      isolated: true,
      choice: { profile: idOf(agent), mode: 'auto' },
      developer: {
        scope: 'folder',
        identity: developerIdentity('checkout', project),
        connections: []
      }
    });
    const parent = await createChat({ title: 'Team', folder: 'checkout' });
    const calls: { name: string; folder: string; body: string; prompt: string }[] = [];
    const together = Promise.withResolvers<void>();
    const sequence: string[] = [];
    const asked = Promise.withResolvers<void>();
    const replied = Promise.withResolvers<void>();
    let proposed = false,
      reason = '',
      owner = '',
      reviews = 0,
      active = 0,
      peak = 0;
    useCliRunner(
      fakeCli(async (run) => {
        const usage = workflowUsage.getStore();
        if (!usage?.chatId || !usage.stageId) {
          if (!proposed) {
            proposed = true;
            reason = await toolThrough(run, 'handoff_work', {
              requestedPermissions: { autoSave: true, commandPrefixes: ['node --test'] },
              tasks: [
                {
                  title: 'Checkout',
                  brief: 'Improve all four sections',
                  chain: chain.map((s) => (s.role === 'build' ? { ...s, mode: undefined } : s))
                }
              ]
            });
          }
          return { text: 'Ready for review.' };
        }
        const worker = workers.get(usage.chatId)!;
        const stage = worker.run.stages[worker.run.current_stage_index];
        const folder = sessionOf(usage.chatId)!.worktree!.folder;
        const body = readFileSync(file(folder), 'utf8');
        calls.push({
          name: stage.name,
          folder,
          body,
          prompt: JSON.stringify([run.input, run.args, run.chatInput?.system])
        });
        const result: Partial<HandoffReceipt> = {
          outcome: 'completed',
          summary: 'Done ' + stage.name
        };
        if (stage.role === 'pm') {
          result.items = assignments;
          result.summary = 'Require all four labels.';
        }
        if (stage.item) {
          assert.equal(worker.task.target.mode, 'auto');
          const { chatChoiceKey } = await import('#lib/server/chat-models.ts');
          assert.equal(
            (await mem.getSetting<{ mode: string }>(chatChoiceKey(usage.chatId)))?.mode,
            'auto'
          );
          const label = stage.item.title;
          if (stage.issues && reviews === 2) {
            assert.match(worker.task.brief, /Check both sides/);
            assert.match(worker.task.brief, /price.test.mjs/);
            const source = join(folder, 'price.mjs');
            if (folder === calls[2].folder) {
              await wait(200);
              writeFileSync(source, 'export const price = 13;');
            } else {
              const test = join(folder, 'price.test.mjs');
              writeFileSync(test, readFileSync(test, 'utf8').replace('12', '13'));
            }
            result.findings = stage.issues.map((issue) => ({
              ...issue,
              resolution: { status: 'fixed' }
            }));
          } else if (stage.issues) {
            writeFileSync(file(folder), body.replace('Cart done', 'Cart corrected'));
            result.findings = [
              {
                id: 'label',
                summary: 'Fixed label',
                severity: 'blocking',
                raisedBy: [],
                resolution: { status: 'fixed' }
              }
            ];
          } else {
            active++;
            peak = Math.max(peak, active);
            const order =
              sequence.push(stepNumber(worker.run.stages, worker.run.current_stage_index)) - 1;
            if (active === 2) together.resolve();
            await Promise.race([together.promise, wait(10000, undefined, { ref: false })]);
            if (order === 0) {
              const roster = await toolThrough(run, 'team_message', {});
              assert.match(roster, /assignment/);
              assert.match(roster, /their_words_/);
              assert.match(
                await toolThrough(run, 'team_message', { to: '3', message: 'Unrelated target' }),
                /Unknown recipient/
              );
              const question = { to: sequence[1], message: 'Where is the price export?' };
              assert.match(await toolThrough(run, 'team_message', question), /Saved for that step/);
              assert.match(await toolThrough(run, 'team_message', question), /Already sent/);
              asked.resolve();
              await Promise.race([replied.promise, wait(7000, undefined, { ref: false })]);
              const reply = await toolThrough(run, 'team_message', {});
              assert.match(reply, /price.mjs/);
            } else if (order === 1) {
              await Promise.race([asked.promise, wait(7000, undefined, { ref: false })]);
              assert.match(await toolThrough(run, 'team_message', {}), /Where is the price export/);
              for (const to of [
                sequence[0],
                ...['2a', '2b', '2c', '2d'].filter((n) => !sequence.includes(n))
              ])
                assert.match(
                  await toolThrough(run, 'team_message', {
                    to,
                    message: 'Use the named price export from price.mjs'
                  }),
                  /Saved for that step/
                );
              replied.resolve();
              writeFileSync(join(folder, 'price.mjs'), 'export const price = 12;');
            } else if (order === 2) {
              const inbox = await toolThrough(run, 'team_message', {});
              assert.doesNotMatch(inbox, /Where is the price export/);
              const path = inbox.match(/named price export from ([a-z]+\.mjs)/)?.[1];
              assert.equal(path, 'price.mjs');
              writeFileSync(
                join(folder, 'price.test.mjs'),
                `import {price} from './${path}'; import assert from 'node:assert/strict'; assert.equal(price, 12);`
              );
              result.summary = 'After integration, run node --test price.test.mjs';
            }

            if (label === 'Cart') {
              owner = stage.id;
              const manifest = JSON.stringify({
                name: 'demo-store',
                version: '0.1.0',
                private: true,
                type: 'module',
                scripts: { dev: 'node scripts/dev.mjs', test: 'node --test' }
              });
              const wrote = await toolThrough(run, 'write_file', {
                path: 'package.json',
                text: manifest
              });
              assert.match(wrote, /Applied in the work session/);
              assert.equal(readFileSync(join(folder, 'package.json'), 'utf8'), manifest);
              assert.match(
                await toolThrough(run, 'run_command', { command: 'node --version' }),
                /exit code 0/
              );
              // A nested package still needs an independent review at the join.
              mkdirSync(join(folder, 'tools'));
              const { setsOf, applySet, codeFor } = await import('#lib/server/live/changes.ts');
              const pending = toolThrough(run, 'write_file', {
                path: 'tools/package.json',
                text: JSON.stringify({
                  private: true,
                  type: 'module',
                  scripts: { test: 'node --test' }
                })
              });
              const waiting = () =>
                setsOf(usage.chatId!).find(
                  (set) =>
                    set.workerTask === worker.task.id &&
                    set.items.some((i) => i.state === 'waiting')
                );
              for (let i = 0; i < 200 && !waiting(); i++) await wait(10);
              const set = waiting();
              assert.ok(set);
              assert.equal(worker.pendingInput?.(), true);
              assert.equal(await Promise.race([pending, wait(30, 'waiting')]), 'waiting');
              const access = await mem.getSetting<import('@uuli/contract').AccessChoice>('access');
              assert.equal(applySet(set, codeFor(set), access!).applied, 1);
              assert.match(await pending, /user applied/);
              assert.ok(!worker.pendingInput?.());
            }

            await wait(label === 'Cart' ? 200 : 30);
            writeFileSync(file(folder), body.replace(label, label + ' done'));
            active--;
          }
        }
        if (stage.role === 'review') {
          if (!reviews++) {
            result.outcome = 'findings';
            result.findings = [
              {
                id: 'label',
                owner,
                summary: 'Correct the cart',
                severity: 'blocking',
                raisedBy: []
              }
            ];
          } else if (reviews === 2) {
            result.outcome = 'blocked';
            result.guidance = 'Should the builders update price.mjs and price.test.mjs?';
            result.summary = 'The price is out of date.';
          } else result.summary = 'Combined checkout verified.';
        }
        await toolThrough(run, 'report_handoff', result);
        return { text: result.summary };
      }).runner
    );
    await say(
      parent.id,
      'Ask Mira to plan a team of parallel Byte builds, Leo to integrate and Scout to review.'
    );
    const card = permitAsks().find((a) => a.chats);
    assert.ok(card?.chats, reason);
    assert.deepEqual(
      card.chats.tasks[0].chain?.map((s) => s.path),
      chain.map((s) => s.path)
    );
    assert.equal(card.chats.tasks[0].chain?.[1].mode, 'auto');
    const approved = chain.map((s) => (s.role === 'build' ? { ...s, mode: 'auto' as const } : s));
    const review = (steps: unknown, combine = true) =>
      answerHandoff(card.id, card.code, true, {
        selected: [0],
        chains: [steps],
        combine,
        autoSave: true,
        autoCommands: true,
        starterPackage: true,
        coordinate: true,
        commands: false,
        worktrees: false,
        developer: true
      });
    assert.equal(await review(chain.map(({ path, ...s }) => s)), false);
    assert.equal(await review(chain, false), false);
    assert.equal(await review(approved), 'started');
    assert.equal(await review(chain), false);
    for (let i = 0; i < 900; i++) {
      await wait(50);
      if (calls.length && queueIdle()) break;
    }
    assert.equal(calls.length, 1, 'Only Mira runs before approval');
    const { decide } = await import('#lib/server/workflows/engine.ts');
    const { drain } = await import('#lib/server/workflows/runtime.ts');
    const paused = (
      await mem.db.query<{ id: string; version: number; status: string; stages: unknown[] }>(
        'select id,version,status,stages from workflow_runs'
      )
    ).rows[0];
    assert.equal(paused.status, 'waiting_gate');
    assert.equal(paused.stages.length, 7);
    assert.ok(await decide(mem.db, paused.id, paused.version, 'advance', ''));
    assert.equal(await decide(mem.db, paused.id, paused.version, 'advance', ''), false);
    await drain();
    for (let i = 0; i < 900 && !queueIdle(); i++) await wait(50);
    const { integrationReview } = await import('#lib/server/workflows/integration.ts');
    const { resume } = await import('#lib/server/workflows/runtime.ts');
    for (const expectedCalls of [5, 8, 12]) {
      if (expectedCalls === 12) {
        const { answerWorkflowInput, restoreWorkflowInputs } =
          await import('#lib/server/workflows/input.ts');
        await restoreWorkflowInputs(mem.db, paused.id);
        const card = permitAsks().find((a) => a.local?.workflowInput?.runId === paused.id)!;
        const builders = card?.local?.workflowInput?.builders;
        assert.ok(builders, JSON.stringify(card?.questions));
        assert.equal(builders.length, 4);
        assert.equal(new Set(builders.map((b) => b.worker)).size, 1);
        const ids = builders.filter((b) => b.suggested).map((b) => b.id);
        assert.equal(ids.length, 2, JSON.stringify(builders));
        const send = (builders: string[]) =>
          answerWorkflowInput(card.id, card.code, true, { builders, note: 'Check both sides' });
        assert.equal(await send(['chain-3']), false);
        assert.equal(await send([ids[0], ids[0]]), false);
        assert.deepEqual((await Promise.all([send(ids), send(ids)])).sort(), [false, true]);
        for (let i = 0; i < 900 && (calls.length < 12 || !queueIdle()); i++) await wait(50);
      }
      const stopped = (
        await mem.db.query<{ version: number; status: string }>(
          'select version,status from workflow_runs where id=$1',
          [paused.id]
        )
      ).rows[0];
      assert.equal(stopped.status, 'interrupted');
      assert.equal(calls.length, expectedCalls);
      const review = await integrationReview(paused.id, stopped.version);
      assert.ok(review);
      assert.deepEqual(
        review.files.map((f) => f.name),
        ['tools/package.json']
      );
      assert.match(review.files[0].why!, /scripts/);
      assert.match(review.files[0].text, /node --test/);
      const action = (digest: string) =>
        resume(paused.id, stopped.version, '', undefined, undefined, { task: review.task, digest });
      const { GET } = await import('../src/routes/api/agents/+server.ts');
      const response = await GET({
        url: new URL('http://localhost/api/agents?details=' + review.task)
      } as Parameters<typeof GET>[0]);
      const displayed = await response.json();
      assert.equal(
        displayed.events.filter((e: { kind: string }) => e.kind === 'team_message').length,
        4
      );
      assert.equal(displayed.integration.digest, review.digest);
      assert.equal(displayed.integration.files[0].name, 'tools/package.json');
      assert.equal(await action('incorrect'), false);
      const source = join(calls.find((c) => c.name.includes('Cart'))!.folder, 'package.json');
      const original = readFileSync(source, 'utf8');
      writeFileSync(source, original + '\n');
      assert.equal(await action(review.digest), false);
      writeFileSync(source, original);
      assert.equal(await action(review.digest), true);
      assert.equal(await action(review.digest), false);
      await drain();
      for (let i = 0; i < 900 && !queueIdle(); i++) await wait(50);
    }
    const rows = (
      await mem.db.query("select stage_id,status,receipt->>'summary' as result from workflow_tasks")
    ).rows;
    assert.equal(calls.length, 14, JSON.stringify(rows));
    assert.equal(peak, 2);
    assert.equal(reviews, 3);
    assert.equal(new Set(calls.slice(1, 5).map((c) => c.folder)).size, 4);
    for (const c of calls.slice(1, 5)) assert.match(c.prompt, /tests needing sibling files/);
    assert.match(calls[5].prompt, /Run the cross-workstream checks/);
    assert.equal(calls[5].body, 'Cart done\nReceipt done\nAddress done\nDelivery done\n');
    assert.match(calls[5].prompt, /After integration, run node --test price.test.mjs/);
    for (const i of [5, 8, 12])
      assert.match(
        execFileSync(process.execPath, ['--test', '--test-reporter=tap', 'price.test.mjs'], {
          cwd: calls[i].folder,
          env: { ...process.env, NODE_TEST_CONTEXT: undefined },
          encoding: 'utf8'
        }),
        /# pass 1/
      );
    assert.equal(calls[5].folder, calls[6].folder);
    assert.match(readFileSync(join(calls[5].folder, 'package.json'), 'utf8'), /node --test/);
    assert.equal(calls[7].folder, calls.find((c) => c.name.includes('Cart'))!.folder);
    assert.equal(calls[8].body, 'Cart corrected\nReceipt done\nAddress done\nDelivery done\n');
    assert.equal(calls[8].folder, calls[9].folder);
    assert.notEqual(calls[8].folder, calls[5].folder);
    assert.match(calls[9].prompt, /Require all four labels/);
    assert.deepEqual(
      new Set(calls.slice(10, 12).map((c) => c.folder)),
      new Set([calls[2].folder, calls[3].folder])
    );
    assert.match(calls[12].prompt, /fresh integration/);
    assert.match(calls[13].prompt, /The price is out of date/);
    assert.equal(calls[12].folder, calls[13].folder);
    assert.notEqual(calls[12].folder, calls[8].folder);
    assert.equal(
      readFileSync(join(calls[12].folder, 'price.mjs'), 'utf8'),
      'export const price = 13;'
    );
    assert.equal(git('status', '--porcelain').toString(), '');
    const template = (
      await mem.db.query<{ payload: import('@uuli/contract').StageDefinition[] }>(
        "select payload from workflow_events where kind='path_template'"
      )
    ).rows[0].payload;
    assert.equal(template.length, 4);
    assert.equal(template[1].forEach?.concurrency, 2);
    assert.ok(
      template.every((s) => !s.briefTemplate && !('permissions' in s) && !('workers' in s))
    );
    await mem.db.query(
      "insert into workflows(id,name,slug,scope,folder_id,stages) values('feature','Delivery','delivery','folder','checkout',$1)",
      [JSON.stringify(template)]
    );
    let reused = '';
    useCliRunner(
      fakeCli(async (run) => {
        reused = await toolThrough(run, 'handoff_work', {
          tasks: [{ title: 'Next checkout', brief: 'Another checkout', workflowSlug: 'delivery' }]
        });
        return { text: 'Review the plan.' };
      }).runner
    );
    await say(parent.id, 'Run my Delivery workflow on another checkout.');
    const next = permitAsks().find((a) => a.chats);
    assert.ok(next?.chats, reused);
    assert.equal(next.chats.tasks[0].chain?.[1].path?.forEach?.max, 5);
    assert.equal(next.chats.tasks[0].chain?.[2].path?.integrate, true);
    assert.equal(await answerHandoff(next.id, next.code, false), 'declined');

    const research = await createChat({ title: 'Compare features' });
    const readChain = chain
      .filter((_, i) => i !== 2)
      .map((s, i) => ({
        ...s,
        role: 'research' as const,
        agentId: 'builtin-architect',
        mode: 'plan' as const,
        workspace: 'new_worktree' as const,
        gate: 'auto' as const,
        path: i === 2 ? { after: [2] } : s.path
      }));
    let researchProposal = '',
      withSession = false;
    const callsOnly: string[] = [];
    useCliRunner(
      fakeCli(async (run) => {
        const usage = workflowUsage.getStore();
        if (!usage?.stageId || !usage.chatId) {
          if (!researchProposal)
            researchProposal = await toolThrough(run, 'handoff_work', {
              resultsOnly: true,
              tasks: [{ title: 'Research', brief: 'Compare features', chain: readChain }]
            });
          return { text: 'Read only.' };
        }
        callsOnly.push(usage.stageId);
        if (sessionOf(usage.chatId)) withSession = true;
        await toolThrough(run, 'report_handoff', {
          outcome: 'completed',
          summary: 'Notes',
          ...(usage.stageId === 'chain-1' && { items })
        });
        return { text: 'Notes' };
      }).runner
    );
    await say(research.id, 'Run a parallel research team without changing files.');
    const researchCard = permitAsks().find((a) => a.chats);
    assert.ok(researchCard?.chats?.resultsOnly, researchProposal);
    const choose = (selected: unknown) =>
      answerHandoff(researchCard.id, researchCard.code, true, {
        selected: [0],
        chains: [selected],
        worktrees: false,
        commands: false,
        autoSave: false
      });
    assert.equal(await choose(readChain.map((s) => ({ ...s, mode: 'ask' }))), false);
    assert.equal(await choose(readChain), 'started');
    for (let i = 0; i < 400; i++) {
      await wait(50);
      if (callsOnly.length && queueIdle()) break;
    }
    assert.equal(callsOnly.length, 5);
    assert.equal(withSession, false);
    assert.equal(
      (
        await mem.db.query(
          "select id from chat_messages where chat_id=$1 and text like '%Combined checkout verified.%'",
          [parent.id]
        )
      ).rows.length,
      1
    );
  }
);
