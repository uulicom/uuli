import { mock, test } from 'node:test';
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
const homes = await import('#lib/server/homes.ts');
mock.module('#lib/server/homes.ts', { exports: { ...homes, macDesktop: () => true } });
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
test('assignments follow the reviewed work even when one custom agent owns several jobs', async () => {
  const { assignmentHeader } = await import('#lib/server/workflows/assignment.ts');
  const stages = chainStages(
    chain.map((s) => ({ ...s, role: 'custom', agentId: 'writer' })),
    () => 'Editor'
  );
  const run = {
    title: 'Publish a field guide',
    stages,
    current_stage_index: 0
  } as import('#lib/server/workflows/engine.ts').Run;
  assert.ok(expand(run, run.stages[0], { items } as HandoffReceipt));
  const header = (index: number, goal: string) =>
    assignmentHeader({ ...run, current_stage_index: index }, 'Editor', goal);
  const intro = header(0, 'Draft a table of contents');
  assert.match(intro, /Your assignment: Draft a table of contents/);
  assert.match(intro, /Starting step.*No earlier result/);
  assert.match(intro, /Later steps.*2a.*2b.*2c/);
  assert.doesNotMatch(intro, /Combine the changes|Build one feature/);
  assert.match(header(2, 'Write the second entry'), /Your item 2 of 3.*Later steps.*3\./s);
  assert.match(header(4, 'Join entries'), /integration.*Preceding steps: 2a.*2b.*2c/s);
  assert.match(header(5, 'Proofread'), /Final step on this path/);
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
  'one chat plan revises a builder, carries a shared checkout fix into the next wave and posts once',
  { skip: process.platform !== 'darwin' },
  async (t) => {
    const project = join(home, 'Code', 'checkout');
    mkdirSync(project, { recursive: true });
    const file = (folder: string) => join(folder, 'checkout.txt');
    const original = items.map((i) => i.title).join('\n') + '\n';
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
    let designer = '';
    let fix = '';
    let seedSeal = '';
    const fixed = 'Cart corrected\nReceipt done\nAddress validated\n';
    const wave: { folder: string; body: string }[] = [];
    const previewPorts: number[] = [];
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
            assert.match(
              JSON.stringify([run.input, run.args, run.chatInput?.system]),
              /what that worker owns.*what it hands off and where it stops/
            );
            proposed = true;
            reason = await toolThrough(run, 'handoff_work', {
              requestedPermissions: { autoSave: true, commandPrefixes: ['node --test'] },
              tasks: [
                {
                  title: 'Checkout',
                  brief: 'Improve all three sections',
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
        const start = worker.run.stages.findIndex((s) => s.id === designer);
        if (start >= 0 && worker.run.current_stage_index >= start) {
          wave.push({ folder, body });
          const result: Partial<HandoffReceipt> = {
            outcome: 'completed',
            summary: 'Checked the added work.'
          };
          if (stage.id === designer) {
            assert.equal(worker.task.target.mode, 'plan');
            result.items = items.slice(0, 2);
          } else if (stage.item) {
            const label = stage.item.title;
            // Both parallel builders inherit the launch choice after a plan extension.
            // Serve their own copy through the real preview supervisor and sandbox.
            assert.ok(stage.permissions?.autoPreviews);
            const lease = await toolThrough(run, 'dev_server', { action: 'lease' });
            const port = Number(lease.match(/127[.]0[.]0[.]1:(\d+)/)?.[1]);
            assert.ok(port, lease);
            const launch = { action: 'start', port, command: 'npm run dev' };
            const response = await toolThrough(run, 'dev_server', launch);
            assert.match(response, /Server ready at/, response);
            previewPorts.push(port);
            assert.match(await toolThrough(run, 'dev_server', { ...launch, port: 4321 }), /Reuse/);
            assert.ok(!permitAsks().some((a) => a.local?.preview));
            writeFileSync(file(folder), body.replace(label, label + ' themed'));
            const filename = join(folder, 'labels.txt');
            const labels = readFileSync(filename, 'utf8');
            assert.equal(labels, original);
            writeFileSync(filename, labels.replace(label, label + ' styled'));
          } else if (stage.role === 'review') result.summary = 'Combined checkout verified.';
          await toolThrough(run, 'report_handoff', result);
          return { text: result.summary };
        }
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
          assert.equal(worker.task.target.mode, 'auto');
          result.items = items;
          result.summary = 'Require all three labels.';
        }
        if (stage.item) {
          assert.equal(worker.task.target.mode, 'auto');
          const { chatChoiceKey } = await import('#lib/server/chat-models.ts');
          assert.equal(
            (await mem.getSetting<{ mode: string }>(chatChoiceKey(usage.chatId)))?.mode,
            'auto'
          );
          const label = stage.item.title;
          if (stage.issues) {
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
              // Two live copies share one agent ID. Ask the selected step only.
              const { openTurn, closeTurn } = await import('#lib/server/live/turn.ts');
              const { workflowPlan } = await import('#lib/server/workflows/adaptive.ts');
              const access = await mem.getSetting<import('@uuli/contract').AccessChoice>('access');
              const turn = openTurn({
                agent,
                access: access!,
                chat: parent.id,
                firstLine: 1,
                now: new Date()
              })!;
              try {
                turn.handoffParent = true;
                turn.teamRun = worker.run.id;
                const plan = await workflowPlan(turn, { action: 'inspect' });
                const { steps } = JSON.parse(plan.lines[0].passage!.passage);
                assert.equal(steps[worker.run.current_stage_index].number, sequence[0]);
                assert.equal(steps[3].number, '2c');
                const answer = await workflowPlan(turn, {
                  action: 'ask',
                  stepId: stage.id,
                  runId: worker.run.id,
                  message: 'Which section are you building?'
                });
                assert.equal(answer.actionOutcome, 'changed');
              } finally {
                closeTurn(turn);
              }
              assert.match(
                await toolThrough(run, 'workflow_plan', { action: 'inspect' }),
                /Read team_message/
              );
              const roster = await toolThrough(run, 'team_message', {});
              assert.match(roster, /Which section are you building/);
              assert.match(
                await toolThrough(run, 'workflow_plan', {
                  action: 'update',
                  message: 'Working on ' + label
                }),
                /Posted in Team chat/
              );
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
              const incoming = await toolThrough(run, 'team_message', {});
              assert.match(incoming, /Where is the price export/);
              assert.doesNotMatch(incoming, /Which section are you building/);
              for (const to of [
                sequence[0],
                ...['2a', '2b', '2c'].filter((n) => !sequence.includes(n))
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
            } else {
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
              mkdirSync(join(folder, 'scripts'));
              writeFileSync(
                join(folder, 'scripts', 'dev.mjs'),
                "import {createServer} from 'node:http'; createServer((req,res)=>res.end('local')).listen(Number(process.env.PORT),'127.0.0.1');"
              );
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
        if (stage.integrate) {
          writeFileSync(join(folder, 'labels.txt'), original);
          if (reviews === 1) {
            // The second wave already points to this integration. Insert a fix
            // between it and the review, using the same checkout as both.
            await mem.db.transaction(async (tx) => {
              const current = (await locked(tx, worker.run.id))!;
              const change = await amend(tx, current, {
                op: 'insert',
                stepId: current.stages[current.current_stage_index + 1].id,
                role: 'build',
                name: 'Validate addresses',
                goal: 'Validate the address line in checkout.txt',
                agentId: 'builtin-builder'
              });
              if ('error' in change) assert.fail(change.error);
              fix = change.stepId;
            });
          }
        }
        if (stage.id === fix) {
          assert.equal(stage.workspace.mode, 'shared_worktree');
          seedSeal = (
            await mem.db.query<{ seal: string }>(
              "select workspace->>'seal' as seal from workflow_tasks where run_id=$1 and stage_id=$2",
              [worker.run.id, stage.workspace.fromStageId]
            )
          ).rows[0].seal;
          assert.ok(seedSeal);
          const saved = await toolThrough(run, 'write_file', { path: 'checkout.txt', text: fixed });
          assert.match(saved, /Applied in the work session/);
        }
        if (stage.role === 'review') {
          assert.match(calls.at(-1)!.prompt, /dev_server stop/);
          assert.match(
            await toolThrough(run, 'dev_server', { action: 'status' }),
            /No managed servers/
          );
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
    const approved = chain.map((s) => ({ ...s, mode: 'auto' as const }));
    const review = (steps: unknown, combine = true) =>
      answerHandoff(card.id, card.code, true, {
        selected: [0],
        chains: [steps],
        combine,
        autoSave: true,
        autoCommands: true,
        autoPreviews: true,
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
    assert.match(calls[0].prompt, /You are Mira.*Your step: 1\./);
    assert.match(calls[0].prompt, /Your assignment: Plan the features/);
    assert.match(
      calls[0].prompt,
      /Shared project brief .*background only.*Improve all three sections/s
    );
    assert.match(calls[0].prompt, /Auto lets you complete that assignment independently/);
    assert.match(calls[0].prompt, /Scope each item to its own deliverable/);
    assert.equal(paused.status, 'waiting_gate');
    assert.equal(paused.stages.length, 6);
    const { locked } = await import('#lib/server/workflows/engine.ts');
    const { amend } = await import('#lib/server/workflows/amend.ts');
    await mem.db.transaction(async (tx) => {
      const run = (await locked(tx, paused.id))!;
      assert.equal(run.stages[1].group?.max, 5);
      const change = await amend(tx, run, {
        op: 'extend',
        name: 'Plan variants',
        goal: 'Draft the variants',
        agentId: 'builtin-pm',
        batch: {
          build: 'Implement the assigned variant',
          combine: 'Combine variants',
          review: 'Check variants',
          max: 4,
          concurrency: 2
        }
      });
      if ('error' in change) assert.fail(change.error);
      designer = change.stepId;
    });
    assert.equal(await decide(mem.db, paused.id, paused.version, 'advance', ''), false);
    assert.ok(await decide(mem.db, paused.id, paused.version + 1, 'advance', ''));
    assert.equal(await decide(mem.db, paused.id, paused.version + 1, 'advance', ''), false);
    await drain();
    for (let i = 0; i < 900 && !queueIdle(); i++) await wait(50);
    const { integrationReview } = await import('#lib/server/workflows/integration.ts');
    const { resume } = await import('#lib/server/workflows/runtime.ts');
    const { GET } = await import('../src/routes/api/agents/+server.ts');
    async function details(task: string) {
      const response = await GET({
        url: new URL('http://localhost/api/agents?details=' + task)
      } as Parameters<typeof GET>[0]);
      return response.json();
    }
    async function recoverLegacySeed(version: number) {
      const siblings = async (status: string) =>
        new Set(
          (
            await mem.db.query<{ id: string }>(
              'select id from workflow_tasks where run_id=$1 and status=$2',
              [paused.id, status]
            )
          ).rows.map((r) => r.id)
        );
      const tasks = await siblings('interrupted');
      assert.equal(tasks.size, 2);
      const seed = (
        await mem.db.query<{ seal: string; continuation: string }>(
          `select workspace->>'seal' as seal, workspace->>'continuationSeal' as continuation
          from workflow_tasks where run_id=$1 and workspace->>'checkout'=$2
          and workspace->>'integrated'='true'`,
          [paused.id, calls[7].folder]
        )
      ).rows;
      assert.equal(seed.length, 1);
      assert.equal(seed[0].seal, seedSeal);
      assert.ok(seed[0].continuation);
      assert.notEqual(seed[0].continuation, seedSeal);
      const automatic = await integrationReview(paused.id, version);
      assert.ok(automatic);
      assert.deepEqual(
        automatic.files.map((f) => f.name),
        ['tools/package.json']
      );

      // Older runs kept the original seal but never recorded the shared edit.
      await mem.db.query(
        "update workflow_tasks set workspace=workspace-'continuationSeal' where run_id=$1 and workspace->>'checkout'=$2",
        [paused.id, calls[7].folder]
      );
      const review = await integrationReview(paused.id, version);
      assert.ok(review?.recovery);
      assert.equal(review.recovery.source, calls[7].name);
      assert.equal(review.recovery.count, 2);
      assert.deepEqual(new Set(review.recovery.tasks), tasks);
      assert.ok(tasks.has(review.task));
      assert.deepEqual(
        review.files.map((f) => f.name),
        ['checkout.txt']
      );
      assert.equal(review.files[0].before, calls[7].body);
      assert.equal(review.files[0].text, fixed);
      const displayed = (await details(review.task)).integration;
      assert.equal(displayed.digest, review.digest);
      assert.deepEqual(displayed.recovery, review.recovery);
      const approve = (digest: string) =>
        resume(paused.id, version, '', undefined, undefined, { task: review.task, digest });
      assert.equal(await resume(paused.id, version, ''), false);
      assert.equal(await approve('incorrect'), false);
      assert.equal(await approve(automatic.digest), false);
      // Unrelated local changes must never appear as part of the worker's fix.
      const other = join(calls[7].folder, 'labels.txt');
      writeFileSync(other, 'An unrecorded change\n');
      assert.equal(await approve(review.digest), false);
      const refused = await integrationReview(paused.id, version);
      assert.ok(refused?.recovery?.problem);
      assert.deepEqual(refused.files, []);
      assert.deepEqual(await siblings('interrupted'), tasks);
      writeFileSync(other, Buffer.from([0, 1, 2]));
      const unsupported = await integrationReview(paused.id, version);
      assert.ok(unsupported?.recovery?.problem);
      assert.deepEqual(unsupported.files, []);
      assert.equal(await resume(paused.id, version, ''), false);
      writeFileSync(other, original);
      assert.equal(await approve(review.digest), true);
      assert.deepEqual(await siblings('queued'), tasks);
      assert.equal(await approve(review.digest), false);
      await drain();
      for (let i = 0; i < 900 && !queueIdle(); i++) await wait(50);
    }
    // Each new checkout reviews the nested manifest. The approved root
    // starter and ordinary text files proceed without another prompt.
    for (const [expectedCalls, later, legacy] of [
      [4, 0],
      [7, 0],
      [10, 1, true],
      [10, 1],
      [10, 2],
      [10, 3]
    ] as const) {
      const stopped = (
        await mem.db.query<{ version: number; status: string }>(
          'select version,status from workflow_runs where id=$1',
          [paused.id]
        )
      ).rows[0];
      assert.equal(stopped.status, 'interrupted');
      assert.equal(calls.length, expectedCalls);
      assert.equal(wave.length, later);
      if (legacy) {
        await recoverLegacySeed(stopped.version);
        continue;
      }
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
      const displayed = await details(review.task);
      assert.equal(
        displayed.events.filter((e: { kind: string }) => e.kind === 'team_message').length,
        3
      );
      assert.equal(
        displayed.events.filter((e: { kind: string }) => e.kind === 'team_update').length,
        1
      );
      assert.equal(displayed.integration.digest, review.digest);
      assert.equal(displayed.integration.files[0].name, 'tools/package.json');
      assert.equal(await action('incorrect'), false);
      const source = join(
        later ? calls[7].folder : calls.find((c) => c.name.includes('Cart'))!.folder,
        'package.json'
      );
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
    assert.equal(calls.length, 10, JSON.stringify(rows));
    assert.equal(peak, 2);
    assert.equal(reviews, 2);
    assert.equal(new Set(calls.slice(1, 4).map((c) => c.folder)).size, 3);
    for (const c of calls.slice(1, 4)) assert.match(c.prompt, /tests needing sibling files/);
    assert.match(calls[4].prompt, /Run the cross-workstream checks/);
    assert.equal(calls[4].body, 'Cart done\nReceipt done\nAddress done\n');
    assert.match(calls[4].prompt, /After integration, run node --test price.test.mjs/);
    for (const i of [4, 7])
      assert.match(
        execFileSync(process.execPath, ['--test', '--test-reporter=tap', 'price.test.mjs'], {
          cwd: calls[i].folder,
          env: { ...process.env, NODE_TEST_CONTEXT: undefined },
          encoding: 'utf8'
        }),
        /# pass 1/
      );
    assert.equal(calls[4].folder, calls[5].folder);
    assert.match(readFileSync(join(calls[4].folder, 'package.json'), 'utf8'), /node --test/);
    assert.equal(calls[6].folder, calls.find((c) => c.name.includes('Cart'))!.folder);
    assert.equal(calls[7].body, 'Cart corrected\nReceipt done\nAddress done\n');
    assert.equal(calls[7].folder, calls[8].folder);
    assert.equal(calls[8].folder, calls[9].folder);
    assert.equal(calls[8].body, calls[7].body);
    assert.equal(calls[9].body, fixed);
    assert.notEqual(calls[7].folder, calls[4].folder);
    assert.equal(wave.length, 5, JSON.stringify(rows));
    assert.equal(previewPorts.length, 2);
    const { previewRows } = await import('#lib/server/live/dev-server.ts');
    assert.ok(!previewRows().some((r) => previewPorts.includes(r.port)));
    assert.equal(wave[0].folder, calls[7].folder);
    assert.equal(new Set(wave.slice(0, 4).map((c) => c.folder)).size, 4);
    assert.equal(wave[3].folder, wave[4].folder);
    for (const c of wave.slice(0, 3)) assert.equal(c.body, fixed);
    for (const c of wave.slice(3)) {
      assert.equal(c.body, 'Cart themed corrected\nReceipt themed done\nAddress validated\n');
      assert.equal(
        readFileSync(join(c.folder, 'labels.txt'), 'utf8'),
        'Cart styled\nReceipt styled\nAddress\n'
      );
    }
    assert.equal(readFileSync(file(calls[7].folder), 'utf8'), fixed);
    assert.equal(readFileSync(join(calls[7].folder, 'labels.txt'), 'utf8'), original);
    assert.match(calls[9].prompt, /Require all three labels/);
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
    const specialist = {
      name: 'Art',
      specialty: 'Designer',
      responsibilities: 'Audit the color choices.',
      guardrails: 'Give feedback only.',
      portrait: 1
    };
    let sawSpecialist = false;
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
              tasks: [
                {
                  title: 'Research',
                  brief: 'Compare features',
                  chain: readChain.map((step, i) =>
                    i === 1 ? { ...step, agentId: undefined, specialist } : step
                  )
                }
              ]
            });
          return { text: 'Read only.' };
        }
        callsOnly.push(usage.stageId);
        if (usage.stageId.startsWith('item-')) {
          const worker = workers.get(usage.chatId)!;
          const assigned = worker.run.stages.find((s) => s.id === usage.stageId)!.workers[0];
          assert.equal(assigned.standIn?.name, 'Art');
          assert.equal(assigned.target.mode, 'plan');
          assert.match(worker.task.brief, /Audit the color choices/);
          assert.match(worker.task.brief, /Give feedback only/);
          sawSpecialist = true;
        }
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
    const guest = researchCard.chats.specialists?.find((a) => a.specialty === 'Designer');
    assert.equal(guest?.icon, 'portrait:guest-1');
    assert.match(guest!.id, /^standin-/);
    assert.equal(researchCard.chats.tasks[0].chain?.[1].agentId, guest!.id);
    readChain[1].agentId = guest!.id;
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
    assert.ok(sawSpecialist);
    assert.equal(
      (await mem.db.query('select id from agents where id=$1', [guest!.id])).rows.length,
      0
    );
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
