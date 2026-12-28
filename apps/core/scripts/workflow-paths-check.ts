// Exercise the actual editor and progress view with a disposable browser and fictional receipts.
import { chromium } from 'playwright-core';
import { build } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import tailwind from '@tailwindcss/vite';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { starterAgents } from '#lib/server/workflows/builtins.ts';
import { starters, compile, definition } from '#lib/server/workflows/library.ts';

import { reviewSelection } from '#lib/server/workflows/chain-schema.ts';
import type { ChatBatch } from '#lib/permits/types.ts';
const root = fileURLToPath(new URL('../', import.meta.url));
const agents = starterAgents([{ cli: 'codex', profileId: 'fixture', mode: 'plan' }], '2026-01-01');
const template = starters().find((s) => s.slug === 'parallel-fix')!;
const bundle = await build({
  root,
  configFile: false,
  define: { __UULI_LOCAL_REVEAL_DIAGNOSTICS__: false, __UULI_VERSION__: JSON.stringify('0.0.0') },
  resolve: {
    alias: {
      '#lib': root + 'src/lib',
      '$app/state': root + 'router.js',
      '$app/navigation': root + 'router.js'
    }
  },
  plugins: [
    svelte({ configFile: false }),
    tailwind(),
    {
      name: 'workflow-paths-check',
      resolveId(id) {
        if (id === root + 'router.js') return id;
        if (id === '/fixture.js') return root + 'fixture.js';
      },
      load(id) {
        if (id === root + 'router.js')
          return 'export const page={url:new URL(location.href)},goto=async()=>{},invalidateAll=async()=>{},beforeNavigate=()=>{},afterNavigate=()=>{};';
        if (id === root + 'fixture.js')
          return `
      export {mount} from 'svelte';
      export {default as Results} from './src/lib/chats/WorkResults.svelte';
      export {default as Invite} from './src/lib/chats/AgentInvite.svelte';
      export {withCards} from './src/lib/chats/timeline.ts';
      export {default as WatchWork} from './src/lib/chats/WatchWork.svelte';
      export {default as Activity} from './src/lib/chats/MissionControl.svelte';
      export {default as ReviewFiles} from './src/lib/chats/IntegrationReview.svelte';
      export {default as FirstChatSetup} from './src/lib/chats/FirstChatSetup.svelte';
      export {default as Settings} from './src/lib/chats/FolderSettings.svelte';
      export {platform} from './src/lib/platform.svelte.ts';
      export {default as Question} from './src/lib/permits/QuestionCard.svelte';
      export {default as Card} from './src/lib/permits/HandoffCard.svelte';
      export {default as Launch} from './src/lib/chats/BatchLauncher.svelte';
      export {default as Editor} from './src/lib/chats/WorkflowEditor.svelte';
      export {default as Paths} from './src/lib/chats/WorkflowPaths.svelte';
      import './src/app.css';`;
      }
    }
  ],
  build: {
    write: false,
    cssCodeSplit: false,
    rolldownOptions: {
      input: '/fixture.js',
      preserveEntrySignatures: 'strict',
      output: { entryFileNames: 'fixture.js' }
    }
  },
  logLevel: 'error'
});
assert('output' in bundle);
const { output } = bundle;
const browser = await chromium.launch({
  executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
});
try {
  const origin = 'http://127.0.0.1/';
  const page = await browser.newPage({ viewport: { width: 1024, height: 890 } });
  page.setDefaultTimeout(6000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.stack ?? e.message));
  const batch: ChatBatch = {
    folder: 'fixture',
    base: 'main',
    proposedPermissions: { autoSave: true, commands: true, commandPrefixes: ['node --test'] },
    provider: 'Codex',
    project: '~/Code/fixture',
    specialists: agents.map((a) => ({
      id: a.id,
      role: a.role,
      label: a.name,
      preferred: a.target.mode,
      instructions: a.instructions,
      icon: a.icon
    })),
    tasks: [
      {
        title: 'Build web calculator v1',
        brief: 'Build a keyboard-friendly calculator with a visible history.',
        chain: [
          {
            agentId: 'builtin-pm',
            goal: 'Plan',
            path: { after: [], name: 'Plan features' },
            gate: 'pause'
          },
          {
            agentId: 'builtin-architect',
            goal: 'Define independent changes and acceptance criteria.',
            path: { after: [1], name: 'Split workstreams' }
          },
          {
            agentId: 'builtin-builder',
            goal: 'Implement your assigned part of the calculator. Check keyboard navigation and cover the new behavior with a regression test.',
            path: { after: [2], name: 'Build workstream', forEach: { max: 6, concurrency: 2 } }
          },
          {
            agentId: 'builtin-architect',
            goal: 'Combine',
            mode: 'ask',
            path: { after: [3], name: 'Combine work', integrate: true }
          },
          {
            agentId: 'builtin-reviewer',
            goal: 'Review',
            mode: 'plan',
            path: { after: [4], name: 'Review', filesFrom: 4, revisions: 2 }
          }
        ]
      }
    ]
  };
  let approved = false;
  let saved: ReturnType<typeof definition.parse> | undefined;
  await page.route('**/*', async (route) => {
    const request = route.request(),
      url = request.url();
    if (url === origin)
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><html><body></body></html>'
      });
    if (url === origin + 'api/permits/handoff-demo') {
      const choice = reviewSelection(batch, request.postDataJSON().selection);
      approved =
        !!choice?.combine &&
        !!choice.coordinate &&
        !!choice.commands &&
        !choice.commandPrefixes &&
        choice.chains?.[0][2].path?.forEach?.concurrency === 3 &&
        choice.chains[0].every((s) => s.mode === 'auto') &&
        choice.chains[0][0].gate === 'pause' &&
        !!choice.autoCommands &&
        !!choice.starterPackage;
      return route.fulfill({ json: { outcome: 'started' } });
    }
    if (url.startsWith(origin + 'api/agents?sidebar'))
      return route.fulfill({ json: { runs: [], waiting: [], summaries: [] } });
    if (url === origin + 'api/agents') {
      saved = definition.parse(request.postDataJSON());
      compile(saved.stages, agents);
      return route.fulfill({ json: { ok: true } });
    }
    if (url === origin + 'agent-portraits.png')
      return route.fulfill({
        body: await readFile(root + 'static/agent-portraits.png'),
        contentType: 'image/png'
      });
    const chunk = output.find((c) => url === origin + c.fileName);
    if (chunk?.type === 'chunk')
      return route.fulfill({ contentType: 'application/javascript', body: chunk.code });
    return route.abort();
  });
  async function show(flow: Pick<typeof template, 'name' | 'stages'>, live = false) {
    await page.goto(origin);
    const css = output.find((c) => c.fileName.endsWith('.css'));
    assert(css?.type === 'asset');
    await page.addStyleTag({ content: String(css.source) });
    await page.evaluate(
      async ({ agents, flow, live }) => {
        const url = '/fixture.js';
        const { mount, Editor, Paths } = await import(url);
        const progress = [
          { stage: 'pm', status: 'completed' },
          { stage: 'plan', status: 'running' },
          { stage: 'build', status: 'completed' }
        ];
        mount(live ? Paths : Editor, {
          target: document.body,
          props: live
            ? { agents, stages: flow.stages, progress }
            : {
                agents,
                folder: 'fixture',
                template: flow,
                close: () => {},
                done: () => {
                  document.title = 'Saved';
                }
              }
        });
      },
      { agents, flow, live }
    );
  }
  await show(template);
  const map = page.getByRole('group', { name: 'Workflow paths' });
  await map.getByRole('button', { name: /Scout/ }).click();
  const test = page.getByRole('checkbox', { name: /Design the regression test/ });
  await test.uncheck();
  const save = page.getByRole('button', { name: 'Save workflow' });
  assert(await save.isDisabled());
  await test.check();
  await page.getByLabel('Step name').fill('Check both results');
  await save.click();
  await page.waitForFunction(() => document.title === 'Saved');
  assert(saved);
  assert.deepEqual(new Set(saved.stages[3].dependsOn), new Set(['plan', 'build']));
  assert.equal(saved.stages[3].workspace.fromStageId, 'build');
  await show(saved);
  await map.getByRole('button', { name: /Check both results/ }).click();
  assert(await test.isChecked());
  await map.getByRole('button', { name: /Leo/ }).click();
  await page.getByRole('button', { name: 'Add parallel step' }).click();
  await page.getByLabel('Step name').fill('Check accessibility');
  await page.getByRole('textbox', { name: /What should/ }).fill('Check keyboard submission.');
  await save.click();
  await page.waitForFunction(() => document.title === 'Saved');
  assert.equal(saved.stages.at(-1)?.dependsOn?.length, 3);
  await show(template, true);
  assert.equal(await map.getByText('Complete', { exact: true }).count(), 2);
  assert.equal(await map.getByText('Running', { exact: true }).count(), 1);
  assert.equal(await map.getByText('Waiting for inputs').count(), 1);
  async function mountReview(chat: boolean) {
    await page.goto(origin);
    const css = output.find((c) => c.fileName.endsWith('.css'));
    assert(css?.type === 'asset');
    await page.addStyleTag({ content: String(css.source) });
    await page.evaluate(
      async ({ template, agents, batch, chat }) => {
        const url = '/fixture.js';
        const { mount, Card, Launch, platform } = await import(url);
        await platform.load(async () =>
          Response.json({ os: 'darwin', features: {}, macDesktop: true })
        );
        const props = chat
          ? { ask: { id: 'handoff-demo', code: 'fixture', chat: 'demo' }, batch }
          : {
              folder: 'fixture',
              library: {
                project: '~/Code/fixture',
                canElevate: true,
                workflows: [template],
                profiles: [{ id: 'fixture', cli: 'codex', label: 'Default' }],
                agents
              },
              close: () => {},
              started: () => {},
              edit: () => {}
            };
        mount(chat ? Card : Launch, { target: document.body, props });
      },
      { template, agents, batch, chat }
    );
  }
  await mountReview(false);
  await page.getByPlaceholder(/Describe the task/).fill('Fix double orders');
  await page.getByRole('button', { name: 'Review and start' }).click();
  for (const label of [
    '1. Write the brief',
    '2a. Design the regression test',
    '2b. Implement the fix',
    '3. Review the fix'
  ])
    assert.equal(await page.locator('summary').filter({ hasText: label }).count(), 1, label);
  const allAuto = page.getByRole('button', { name: 'Set all to Auto' });
  const undoAuto = page.getByRole('button', { name: 'Undo Auto' });
  await allAuto.click();
  assert.equal(await page.locator('summary strong').filter({ hasText: 'Auto' }).count(), 4);
  await undoAuto.click();
  await mountReview(true);
  assert(await allAuto.isDisabled());
  await page.evaluate(() => document.documentElement.classList.add('dark'));
  const launch = page.getByRole('button', { name: /Run team/ });
  assert(await launch.isEnabled());
  const editPlan = page.getByRole('button', { name: 'Edit plan' });
  await editPlan.click();
  const permission = page.getByRole('combobox', { name: 'Permission mode' });
  assert.match(await permission.innerText(), /Ask me/);
  await page.keyboard.press('Escape');
  batch.developer = 'isolated';
  await mountReview(true);
  await allAuto.click();
  await page.getByText('All steps use Auto.', { exact: false }).waitFor();
  await undoAuto.click();
  await page.getByText(/Mira · Plan/).waitFor();
  await page.evaluate(() => document.documentElement.classList.add('dark'));
  await editPlan.click();
  const modal = page.getByRole('dialog', { name: 'Edit plan' });
  const parallel = modal.getByRole('spinbutton', { name: 'At once' });
  assert.match(await permission.innerText(), /Auto.*Agent default/);
  await permission.click();
  await page.getByRole('option', { name: 'Ask me' }).click();
  assert.match(await permission.innerText(), /Ask me/);
  await parallel.fill('3');
  await page.setViewportSize({ width: 390, height: 780 });
  assert(await modal.evaluate((el) => el.scrollWidth <= el.clientWidth));
  await modal.getByRole('combobox', { name: 'Select step' }).click();
  await page.getByRole('option', { name: /Combine work/ }).click();
  assert.equal(
    await modal.getByRole('button', { name: 'Combine files' }).getAttribute('aria-pressed'),
    'true'
  );
  await modal.getByRole('button', { name: 'Cancel' }).click();
  await page.setViewportSize({ width: 1024, height: 890 });
  await editPlan.click();
  assert.equal(await parallel.inputValue(), '2');
  assert.match(await permission.innerText(), /Auto/);
  await parallel.fill('3');
  await modal.getByLabel('Maximum items').fill('2');
  assert(await modal.getByRole('button', { name: 'Apply changes' }).isDisabled());
  await modal.getByLabel('Maximum items').fill('6');
  await modal.getByRole('button', { name: /Review.*Scout/ }).click();
  assert.equal(await modal.getByLabel('Revision rounds').inputValue(), '2');
  await modal.getByLabel('Save as workflow').check();
  await modal.getByLabel('Workflow name').fill('Calculator team');
  await modal.getByRole('button', { name: 'Save and apply' }).click();
  await modal.waitFor({ state: 'hidden' });
  assert.equal(saved?.stages[2].forEach?.concurrency, 3);
  await allAuto.click();
  assert.equal(await page.getByRole('switch', { name: /coordinate/ }).count(), 0);
  if (process.env.UULI_PROPOSAL_PREVIEW) {
    await page.setViewportSize({ width: 700, height: 850 });
    await page.screenshot({ fullPage: true, path: process.env.UULI_PROPOSAL_PREVIEW });
    await page.setViewportSize({ width: 1024, height: 890 });
  }
  await page.getByText('Access and files', { exact: true }).click();
  const coordinate = page.getByRole('switch', { name: /Let parallel agents coordinate/ });
  const combine = page.getByRole('switch', { name: /Combine eligible text edits/ });
  const checks = page.getByRole('switch', { name: 'Allow all supported sandboxed checks' });
  for (const toggle of [coordinate, combine, checks]) {
    assert(await toggle.isChecked());
    await toggle.click();
    assert(!(await toggle.isChecked()));
    if (toggle === combine) assert(await launch.isDisabled());
    await toggle.click();
  }
  const limitedChecks = page.getByRole('checkbox', { name: 'Limit Auto to these checks' });
  assert(await limitedChecks.isChecked());
  await limitedChecks.uncheck();
  await page.getByRole('checkbox', { name: /Allow Auto to create/ }).check();
  const sent = page.waitForResponse((r) => r.url().endsWith('permits/handoff-demo'));
  await launch.click();
  await sent;
  assert(approved);

  // A solo proposal can switch the current profile to Auto and back.
  const originalTasks = batch.tasks;
  batch.defaultWorker = batch.specialists![0].id;
  batch.tasks = [{ title: 'Build the garden', brief: 'Add herbs' }];
  await mountReview(true);
  await allAuto.click();
  assert(await allAuto.isDisabled());
  await undoAuto.click();
  assert(await allAuto.isEnabled());
  batch.tasks = originalTasks;
  delete batch.defaultWorker;

  await page.goto(origin);
  let previewTask = '';
  await page.route('**/api/chats/demo/results*', async (route) => {
    if (route.request().method() === 'POST') {
      const data = route.request().postDataJSON();
      if (data.action === 'preview') previewTask = data.task;
      return route.fulfill({ json: { status: 'waiting' } });
    }
    return route.fulfill({
      json: [
        {
          run: 'app',
          task: 'worker',
          child: 'worker',
          files: [{ id: 'page', name: 'index.html', media: 'html' }],
          checks: [],
          blockers: 0,
          copy: { changes: [] }
        },
        {
          run: 'app',
          task: 'integrated',
          child: 'review',
          copyTask: 'integrated',
          files: [],
          checks: [],
          blockers: 0,
          copy: { app: true, changes: [{ path: 'index.html' }, { path: 'main.js' }] }
        }
      ]
    });
  });
  await page.evaluate(async () => {
    const url = '/fixture.js';
    const { mount, Results } = await import(url);
    mount(Results, {
      target: document.body,
      props: {
        parent: 'demo',
        line: 'summary',
        folder: 'fixture',
        runs: [{ id: 'app', title: 'Garden', status: 'Completed' }],
        live: []
      }
    });
  });
  await page.getByRole('button', { name: 'Preview app' }).click();
  await page.getByText(/Review “Preview the app”/).waitFor();
  assert.equal(previewTask, 'integrated');
  assert.equal(await page.locator('iframe').count(), 0);
  assert.equal(
    await page.getByRole('button', { name: /Source files/ }).getAttribute('aria-expanded'),
    'false'
  );

  // Long prompts keep their references in a single row and leave the controls usable.
  await page.goto(origin);
  const styles = output.find((c) => c.fileName.endsWith('.css'));
  assert(styles?.type === 'asset');
  await page.addStyleTag({ content: String(styles.source) });
  await page.evaluate(async (agents) => {
    const url = '/fixture.js';
    const { mount, Invite, ReviewFiles } = await import(url);
    document.documentElement.classList.add('dark');
    const bar = document.createElement('div');
    bar.style.cssText =
      'display:flex;align-items:center;gap:8px;flex-wrap:wrap;max-width:690px;padding:12px';
    const tools = document.createElement('span');
    tools.textContent = 'Codex · GPT · High · Ask me';
    bar.append(tools);
    document.body.append(bar);
    mount(Invite, {
      target: bar,
      props: {
        conversation: { agents, profiles: [] },
        parent: 'demo',
        folder: 'fixture',
        text: 'Have @Mira plan a calculator, @Leo split it, one @Byte per workstream and @Scout combine and review.',
        answer: '',
        clear: () => {},
        change: (text: string) => {
          document.title = text;
        }
      }
    });
    const send = document.createElement('button');
    send.textContent = 'Send';
    send.style.marginInlineStart = 'auto';
    bar.append(send);
    mount(ReviewFiles, {
      target: document.body,
      props: {
        review: {
          task: 'fixture',
          digest: 'demo',
          files: [
            {
              name: 'package.json',
              why: 'This changes the package scripts.',
              before: null,
              text: '{"scripts":{"test":"node --test"}}'
            }
          ]
        }
      }
    });
  }, agents);
  const routing = page.getByRole('group', { name: 'Message routing' });
  await routing.getByText(/4 references/).waitFor();
  for (const width of [700, 390, 320]) {
    await page.setViewportSize({ width, height: 780 });
    assert(
      await routing.evaluate(
        (el) => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().height < 50
      )
    );
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
  await routing.getByText('Ask in chat').click();
  await routing.getByText('Send to Uuli').click();
  await routing.getByText(/4 references/).click();
  await routing.getByLabel('Remove Leo').click();
  assert.doesNotMatch(await page.title(), /@Leo/);
  assert.match(await page.title(), /@Byte/);
  await page.getByText('package.json', { exact: true }).waitFor();
  const approval = page.getByLabel(/Allow these exact changes/);
  assert(!(await approval.isChecked()));
  await approval.check();
  await page.setViewportSize({ width: 1024, height: 890 });

  // Set up a project, grant Developer Mode, then adjust worker limits in the same form.
  const grant = { scope: 'folder', identity: 'a'.repeat(64), connections: [] };
  const writes: Array<{ developer?: unknown; maxConcurrentWorkers?: number; project?: string }> =
    [];
  let ready = false;
  await page.route(origin + 'api/**', async (route) => {
    const req = route.request();
    const profile = {
      id: 'fixture',
      cli: 'codex',
      label: 'Default',
      models: [],
      saved: {},
      inherited: {}
    };
    switch (new URL(req.url()).pathname) {
      case '/api/platform':
        return route.fulfill({ json: { os: 'darwin', features: {}, macDesktop: true } });
      case '/api/agents':
        if (!new URL(req.url()).searchParams.has('library')) return route.fallback();
        return route.fulfill({ json: { agents, workflows: [] } });
      case '/api/live-writes':
        return route.fulfill({ json: { folders: [], isolated: true } });
      case '/api/projects':
        return route.fulfill({ json: { projects: [], chats: [], defaults: {} } });
      case '/api/chat-models':
        return route.fulfill({ json: { profiles: [profile], primary: profile.id } });
      case '/api/chats/folders/fixture': {
        const body = req.postDataJSON();
        if (body?.startProject) {
          ready ||= body.revision === 'first';
          return route.fulfill({ json: ready ? { ready } : { kind: 'create', revision: 'first' } });
        }
        if (req.method() === 'PUT') {
          writes.push(body);
          return route.fulfill({
            json: { ...body, developer: body.developer ? grant : undefined }
          });
        }
      }
    }
    return route.abort();
  });
  await page.goto(origin);
  await page.evaluate(async () => {
    const url = '/fixture.js';
    const { mount, Settings, platform } = await import(url);
    await platform.load();
    mount(Settings, {
      target: document.body,
      props: {
        folder: { id: 'fixture', name: 'Team Demo' },
        defaults: {},
        close: () => {
          document.title = 'Closed';
        }
      }
    });
  });
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await button('New project').click();
  await button('Create and save').click();
  await button('Check project setup').waitFor();
  assert.equal(writes[0].project, '~/Uuli/Projects/team-demo');
  assert.equal(await page.title(), '');
  await button('Enable Developer Mode').click();
  await button('Enable and save').click();
  await page
    .getByText(/On for this folder/)
    .first()
    .waitFor();
  assert.equal(writes[1].developer, true);
  assert.equal(await page.title(), '');
  assert(await button('Save settings').isDisabled());
  await page.getByText('Workflow and agent notes for this folder').click();
  await page.getByLabel('Concurrent workers').fill('2');
  await button('Save settings').click();
  await page.waitForFunction(() => document.title === 'Closed');
  assert.equal(writes.length, 3);
  assert.deepEqual(writes[2].developer, grant);
  assert.equal(writes[2].maxConcurrentWorkers, 2);
  // Starting with Developer Mode still requires two distinct confirmations.
  const actions: string[] = [];
  const project = '~/Uuli/Projects/team-demo';
  await page.route(origin + 'api/chats/folders/first*', async (route) => {
    const req = route.request();
    if (req.method() === 'GET')
      return route.fulfill({
        json: actions.length
          ? {
              canEnable: true,
              project,
              profile: 'fixture',
              identity: grant.identity,
              connectionsOff: false
            }
          : { canEnable: true }
      });
    const data = req.postDataJSON();
    assert.equal(data.setupChat, 'empty');
    if (data.action === 'create') {
      if (data.name === 'Taken') return route.fulfill({ status: 422, json: {} });
      assert.equal(data.name, 'Team Demo');
      assert.equal(data.identity, undefined);
    } else {
      assert.equal(data.identity, grant.identity);
      assert.equal(data.project, project);
    }
    actions.push(data.action);
    return route.fulfill({ json: {} });
  });
  const quick = async () => {
    await page.goto(origin);
    await page.addStyleTag({ content: String(styles.source) });
    await page.evaluate(async () => {
      const url = '/fixture.js';
      const { mount, FirstChatSetup } = await import(url);
      document.body.style.cssText = 'min-height:100vh;display:flex;padding:16px';
      mount(FirstChatSetup, {
        target: document.body,
        props: {
          folder: { id: 'first', name: 'Team Demo' },
          chat: 'empty',
          changed: (_: string, enabled: boolean) =>
            (document.title += enabled ? 'Enabled' : 'Created'),
          finish: () => (document.title += 'Done')
        }
      });
    });
  };
  await page.setViewportSize({ width: 570, height: 540 });
  await quick();
  await button('Just chat').waitFor();
  await button('Just chat').click();
  await page.waitForFunction(() => document.title === 'Done');
  await page.setViewportSize({ width: 330, height: 480 });
  await quick();
  await page.getByRole('button', { name: /^Create project/ }).click();
  await page.keyboard.press('Escape');
  assert.equal(actions.length, 0);
  const enable = page.getByRole('button', { name: /^Enable Developer Mode/ });
  await enable.click();
  const review = page.getByRole('alertdialog', { name: 'Create a new project?' });
  await review.getByLabel('Project name').fill('Taken');
  await review.getByRole('button', { name: 'Create project' }).click();
  await review.getByRole('alert').waitFor();
  await review.getByLabel('Project name').fill('Team Demo');
  await review.getByRole('button', { name: 'Create project' }).dblclick();
  const developerReview = page.getByRole('alertdialog', {
    name: 'Enable Developer Mode for this folder?'
  });
  await developerReview.waitFor();
  assert(await developerReview.getByText(/as your Mac user/).isVisible());
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.deepEqual(actions, ['create']);
  await developerReview.getByRole('button', { name: 'Cancel' }).click();
  await developerReview.waitFor({ state: 'hidden' });
  await page.getByText('Project ready').waitFor();
  await enable.click();
  await button('Enable and save').click();
  await page.waitForFunction(() => document.title === 'CreatedEnabledDone');
  assert.deepEqual(actions, ['create', 'enable']);
  await page.setViewportSize({ width: 380, height: 800 });
  await page.goto(origin);
  await page.addStyleTag({ content: String(styles.source) });
  const replies: unknown[] = [];
  await page.route(origin + 'api/permits/review', (route) => {
    replies.push(route.request().postDataJSON().selection);
    return route.fulfill({ json: { ok: true } });
  });
  await page.evaluate(async () => {
    const url = '/fixture.js';
    const { mount, Question } = await import(url);
    const builders = ['Engine', 'Tests', 'Markup', 'Controls'].map((name, i) => ({
      id: 'part-' + i,
      worker: 'Byte',
      name,
      files: [name + '.ts'],
      suggested: i < 2
    }));
    const questions = [
      {
        id: 'ask',
        question: 'Fix the price?',
        choices: [{ label: 'Retry this stage' }],
        multiple: false
      }
    ];
    const ask = {
      id: 'review',
      code: 'fixture',
      local: { workflowInput: { workerName: 'Scout', stageName: 'Review', builders } }
    };
    mount(Question, { target: document.body, props: { ask, questions } });
  });
  assert.equal(await page.getByRole('checkbox').count(), 4);
  assert.equal(await page.getByRole('checkbox', { checked: true }).count(), 2);
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await button('Reply to Scout').click();
  await page.getByRole('textbox').fill('Yes.');
  await button('Send answer').click();
  await button('Send back for changes').click();
  await page.getByRole('checkbox', { name: /Engine/ }).uncheck();
  await page.getByRole('checkbox', { name: /Tests/ }).uncheck();
  assert(await button('Send back for changes').isDisabled());
  await page.getByRole('checkbox', { name: /Tests/ }).check();
  await page.getByRole('textbox').fill('Cover the edge case');
  await button('Send to Byte').click();
  await button('Reply to Scout').click();
  assert.deepEqual(replies, [[['Yes.']], { builders: ['part-1'], note: 'Cover the edge case' }]);
  await page.setViewportSize({ width: 1024, height: 890 });
  await page.goto(origin);
  await page.addStyleTag({ content: String(styles.source) });
  await page.evaluate(async () => {
    const url = '/fixture.js';
    const { mount, WatchWork, withCards } = await import(url);
    const row = {
      id: 'a',
      title: 'Earlier',
      folder: 'my folder',
      runstate: 'interrupted',
      status: 'interrupted',
      started: 1
    };
    const runs = [
      {
        ...row,
        id: 'b&c',
        title: 'Calculator ' + 'x'.repeat(100),
        child: 'worker',
        runstate: 'running',
        status: 'running',
        started: 3
      },
      row,
      { ...row, id: 'done', runstate: 'completed' }
    ];
    const stream = document.createElement('main');
    stream.className = '@container flex flex-col gap-5 p-4';
    document.body.append(stream);
    const reply = {
      id: 'reply',
      role: 'uuli',
      text: 'Another message',
      created_at: new Date(2).toISOString()
    };
    for (const item of withCards([reply], [], [], [], [], runs)) {
      if ('workflow' in item) mount(WatchWork, { target: stream, props: { run: item.workflow } });
      else stream.append(Object.assign(document.createElement('p'), { textContent: item.text }));
    }
  });
  const links = page.getByRole('link', { name: /Watch the work/ });
  assert.equal(await links.count(), 2);
  assert.deepEqual(
    await page.locator('main > *').evaluateAll((items) => items.map((el) => el.tagName)),
    ['ARTICLE', 'P', 'ARTICLE']
  );
  assert.match(await links.first().innerText(), /Needs input/);
  assert.match(await links.last().innerText(), /Calculator/);
  assert.equal(
    await links.last().locator('time').getAttribute('datetime'),
    new Date(3).toISOString()
  );
  await page.setViewportSize({ width: 330, height: 540 });
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  const destination = origin + 'agents?folder=my+folder&tab=activity&run=b%26c';
  await page.route(destination, (r) =>
    r.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' })
  );
  await links.last().click();
  await page.waitForURL(destination);
  await page.setViewportSize({ width: 1400, height: 850 });
  await page.addStyleTag({ content: String(styles.source) });
  const stages = [
    { name: 'Plan features', agentId: 'builtin-pm', dependsOn: [] },
    { name: 'Split into workstreams', agentId: 'builtin-architect', dependsOn: ['0'] },
    ...[
      'Calculator engine',
      'Acceptance test suite',
      'Page markup and styles',
      'Button and keyboard controller',
      'Package scripts and dev server'
    ].map((title) => ({
      name: 'Build workstream · ' + title,
      item: { title },
      agentId: 'builtin-builder',
      dependsOn: ['1']
    })),
    {
      name: 'Combine workstreams',
      agentId: 'builtin-reviewer',
      dependsOn: ['2', '3', '4', '5', '6'],
      integrate: true
    },
    { name: 'Review', agentId: 'builtin-reviewer', dependsOn: ['7'] }
  ].map((s, i) => ({ ...s, id: String(i), workspace: { mode: 'new_worktree' } }));
  const steps = stages.slice(0, 7).map((s, i) => ({
    stage: s.id,
    agent: s.agentId,
    task: i === 3 ? 'task' : 'task' + i,
    child: 'worker' + i,
    attempt: 1,
    ms: 5600,
    tokens: 320,
    status: i === 3 ? 'running' : i === 6 ? 'waiting_user' : 'completed'
  }));
  await page.route(origin + 'api/agents?folder=*', (r) =>
    r.fulfill({
      json: [
        {
          id: 'b&c',
          parent: 'demo',
          child: 'worker3',
          title: 'Build a basic web calculator',
          stage: stages[3].name,
          goal: 'Verify all operations and keyboard shortcuts.',
          status: 'running',
          runstate: 'running',
          task: 'task',
          version: 1,
          chain: stages.map((s) => s.name),
          idx: 3,
          started: new Date().toISOString(),
          tokens: '0',
          agent: 'builtin-builder',
          cli: 'codex'
        }
      ]
    })
  );
  await page.route(origin + 'api/agents?details=task', (r) =>
    r.fulfill({
      json: {
        version: 1,
        stages,
        steps,
        profiles: [],
        events: [
          {
            kind: 'team_message',
            payload: { from: '2', to: '3', text: 'Import calculate from engine.mjs' }
          }
        ]
      }
    })
  );
  await page.evaluate(async (agents) => {
    const url = '/fixture.js';
    const { mount, Activity } = await import(url);
    document.documentElement.classList.add('dark');
    mount(Activity, {
      target: document.body,
      props: { folder: new URL(location.href).searchParams.get('folder'), library: { agents } }
    });
  }, agents);
  await page.getByRole('heading', { name: 'Team chat' }).waitFor();
  await page.getByRole('heading', { name: 'Team progress' }).waitFor();
  await page.getByRole('group', { name: 'Workflow paths' }).waitFor();
  await page.getByText('Agent messages · 1').click();
  await page.getByText('Import calculate from engine.mjs').waitFor();
  await page.getByText(/3a · Calculator engine → 3b · Acceptance test suite/).waitFor();
  await page.getByRole('button', { name: /Time and tokens/ }).click();
  const overview = page.getByRole('dialog');
  await overview.getByRole('button', { name: 'Overview' }).click();
  await overview.getByText('5 of 9 complete').waitFor();
  assert.match(
    await overview.getByRole('link', { name: /3e.*Package scripts/ }).innerText(),
    /Needs your input/
  );
  assert.equal(
    await overview.getByRole('link', { name: /3b.*Acceptance/ }).getAttribute('href'),
    '/chats/worker3'
  );
  if (process.env.UULI_OVERVIEW_PREVIEW) {
    await page.setViewportSize({ width: 1200, height: 1024 });
    await overview.screenshot({ path: process.env.UULI_OVERVIEW_PREVIEW });
  }
  await page.setViewportSize({ width: 320, height: 720 });
  assert(await overview.evaluate((el) => el.scrollWidth <= el.clientWidth));
  assert.deepEqual(errors, []);
  console.log(
    'Verified editing, save, reopen, out-of-order progress, parallel numbering, Auto and undo, launch approval, folder saves, first-chat setup, watch links, review handoffs and the run overview.'
  );
} finally {
  await browser.close();
}
