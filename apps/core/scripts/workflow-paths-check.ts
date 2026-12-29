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
          return `let before;
          export const page={url:new URL(location.href)},goto=async(href)=>{document.title=href},invalidateAll=async()=>{},beforeNavigate=(fn)=>{before=fn},afterNavigate=()=>{};
          export function navigate(url) {
            before?.({to:{url}});
            before=undefined;
            history.pushState({},'',url);
            page.url=url;
          }`;
        if (id === root + 'fixture.js')
          return `
      export {mount,unmount} from 'svelte';
      export {navigate} from '$app/navigation';
      export {chats} from './src/lib/chats/store.svelte.ts';
      export {default as Results} from './src/lib/chats/WorkResults.svelte';
      export {default as Invite} from './src/lib/chats/AgentInvite.svelte';
      export {withCards} from './src/lib/chats/timeline.ts';
      export {default as WorkerNav} from './src/lib/chats/StageStrip.svelte';
      export {default as WatchWork} from './src/lib/chats/WatchWork.svelte';
      export {default as Activity} from './src/lib/chats/MissionControl.svelte';
      export {default as ReviewFiles} from './src/lib/chats/IntegrationReview.svelte';
      export {default as FirstChatSetup} from './src/lib/chats/FirstChatSetup.svelte';
      export {default as Settings} from './src/lib/chats/FolderSettings.svelte';
      export {platform} from './src/lib/platform.svelte.ts';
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
    if (url === origin + 'stand-ins.png')
      return route.fulfill({
        body: await readFile(root + 'static/stand-ins.png'),
        contentType: 'image/png'
      });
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
  await page.getByRole('button', { name: 'Own the outcome' }).click();
  assert(await page.getByText(/Let the team add specialists/).isVisible());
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
  await page.getByRole('button', { name: 'Adapt the plan' }).click();
  await page.getByRole('button', { name: /Automatic plan changes.*4 changes/ }).click();
  await page.getByRole('spinbutton', { name: 'Changes' }).fill('6');
  await page.getByRole('spinbutton', { name: 'Changes' }).blur();
  await page.getByRole('button', { name: /Automatic plan changes.*6 changes/ }).waitFor();
  await page.getByText(/Uuli asks before the next plan change/).waitFor();
  await page.getByText(/including cached tokens/).waitFor();
  if (process.env.UULI_ADAPTIVE_CARD)
    await page.screenshot({ path: process.env.UULI_ADAPTIVE_CARD, fullPage: true });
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
  const starterPackage = page.getByRole('checkbox', { name: /Allow Auto to create/ });
  assert(await starterPackage.isChecked());
  const sent = page.waitForResponse((r) => r.url().endsWith('permits/handoff-demo'));
  await launch.click();
  await sent;
  assert(approved);

  // An explicit opt-out survives changing edit permissions in the same proposal.
  await mountReview(true);
  await page.getByText('Access and files', { exact: true }).click();
  assert(await starterPackage.isChecked());
  await starterPackage.uncheck();
  const autoSave = page.getByRole('switch', { name: 'Auto-save edits' });
  await autoSave.click();
  assert.equal(await starterPackage.count(), 0);
  await autoSave.click();
  assert(!(await starterPackage.isChecked()));
  const optedOut = page.waitForRequest((r) => r.url().endsWith('permits/handoff-demo'));
  await launch.click();
  const selection = (await optedOut).postDataJSON().selection;
  assert(reviewSelection(batch, selection));
  assert.equal(selection.starterPackage, undefined);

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
  let previewActive = false;
  const previewActions: string[] = [];
  await page.route('**/api/chats/demo/results*', async (route) => {
    if (route.request().method() === 'POST') {
      const data = route.request().postDataJSON();
      if (data.action === 'preview') previewTask = data.task;
      if (['stop', 'restart'].includes(data.action)) assert.equal(data.control, 'lease');
      previewActions.push(data.action);
      previewActive = previewActions.length <= 2;
      return route.fulfill({
        json: {
          status:
            data.action === 'help'
              ? 'waiting'
              : data.action === 'stop'
                ? 'stopped'
                : previewActive
                  ? 'ready'
                  : 'failed'
        }
      });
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
          copy: {
            app: true,
            ...(previewActive ? { control: 'lease', preview: 'http://127.0.0.1:4444/' } : {}),
            changes: [{ path: 'index.html' }, { path: 'main.js' }]
          }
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
  const openPreview = page.getByRole('link', { name: /Open preview/ });
  assert.equal(await openPreview.getAttribute('href'), 'http://127.0.0.1:4444/');
  await page.getByRole('button', { name: 'Restart', exact: true }).click();
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  await page.getByRole('button', { name: 'Preview app' }).click();
  await page.getByRole('button', { name: 'Ask Uuli for help' }).click();
  await page.getByText(/Review “Troubleshoot app preview”/).waitFor();
  assert.deepEqual(previewActions, ['preview', 'restart', 'stop', 'preview', 'help']);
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
  await page.setViewportSize({ width: 1024, height: 890 });
  await page.goto(origin);
  await page.addStyleTag({ content: String(styles.source) });
  await page.evaluate(async () => {
    const url = '/fixture.js';
    const { mount, WatchWork, WorkerNav, withCards } = await import(url);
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
    const plan = document.createElement('div');
    plan.style.blockSize = '100dvh';
    document.body.append(plan);
    const names = [
      'Write the brief',
      'Split into workstreams',
      'Calculator engine',
      'Keyboard controls',
      'Button layout',
      'Integration tests',
      'Package scripts',
      'Combine changes',
      'Review the app'
    ];
    mount(WorkerNav, {
      target: plan,
      props: {
        run: {
          ...runs[0],
          parent: 'original',
          idx: 3,
          stages: names.map((name, i) => {
            const agent = ['Mira', 'Leo', 'Byte', 'Byte', 'Art', 'Byte', 'Byte', 'Leo', 'Scout'][i];
            const icon =
              'portrait:' +
              [
                'pm',
                'architect',
                'builder',
                'builder',
                'guest-24',
                'builder',
                'builder',
                'architect',
                'reviewer'
              ][i];
            const task = {
              agent,
              child: 'worker-' + i,
              attempt: 1,
              taskId: 'task-' + i,
              status: i === 3 ? 'running' : i === 5 ? 'waiting_user' : 'completed'
            };
            return {
              name,
              agent,
              icon,
              after: i === 0 ? [] : i === 1 ? [1] : i === 7 ? [3, 4, 5, 6, 7] : i === 8 ? [8] : [2],
              attempts:
                i >= 7
                  ? []
                  : i === 3
                    ? [
                        { ...task, taskId: 'old', status: 'failed' },
                        { ...task, attempt: 2 }
                      ]
                    : [task]
            };
          })
        },
        id: 'worker-3'
      }
    });
    plan.addEventListener('click', (event) => {
      const link = event.target instanceof Element && event.target.closest('a');
      if (link) {
        event.preventDefault();
        document.title = link.getAttribute('href')!;
      }
    });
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
  const back = page.getByRole('link', { name: 'Back to team chat' });
  assert.equal(await back.evaluate((link) => (link as HTMLAnchorElement).href), destination);
  const planButton = page.getByRole('button', { name: 'Plan', exact: true });
  await planButton.click();
  const drawer = page.getByRole('dialog', { name: 'Plan' });
  const menu = page.getByRole('navigation', { name: 'Agent chats' });
  const activePass = menu.locator('[aria-current="page"]');
  await drawer.waitFor();
  assert.match(await activePass.innerText(), /Pass 2/);
  assert.equal(await activePass.getAttribute('href'), '/chats/worker-3#handoff-task-3');
  assert.equal(
    await drawer.getByRole('link', { name: 'Parent chat' }).getAttribute('href'),
    '/chats/original'
  );
  assert(await menu.evaluate((el) => el.scrollWidth <= el.clientWidth));
  if (process.env.UULI_WORKER_NAV)
    await page.screenshot({ path: process.env.UULI_WORKER_NAV, animations: 'disabled' });
  await page.keyboard.press('Escape');
  await drawer.waitFor({ state: 'detached' });
  assert(await planButton.evaluate((el) => el === document.activeElement));
  await planButton.click();
  await menu.getByRole('link', { name: /3c.*Art/ }).click();
  await page.waitForFunction(() => document.title === '/chats/worker-4');
  await drawer.waitFor({ state: 'detached' });
  await page.setViewportSize({ width: 1000, height: 700 });
  const rail = page.getByRole('complementary', { name: 'Workflow plan' });
  await rail.waitFor();
  assert.equal(await planButton.count(), 0);
  await activePass.waitFor();
  assert.equal(await menu.getByRole('link').count(), 8);
  await menu.getByText('5 parallel steps').waitFor();
  await rail.getByText('5 of 9 complete').waitFor();
  assert.equal(await menu.getByText('Upcoming').count(), 2);
  await menu.getByRole('link', { name: /3d.*Needs your input/ }).waitFor();
  assert.equal(
    await menu.getByRole('link', { name: /3b.*Pass 1/ }).getAttribute('href'),
    '/chats/worker-3#handoff-old'
  );
  if (process.env.UULI_TEAM_PREVIEW) {
    await page.evaluate(() => document.documentElement.classList.add('dark'));
    await rail.screenshot({
      path: process.env.UULI_TEAM_PREVIEW + '-worker.png',
      animations: 'disabled'
    });
  }
  await menu.getByRole('link', { name: /3b.*Pass 1/ }).click();
  await page.waitForFunction(() => document.title === '/chats/worker-3#handoff-old');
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
  let version = 1;
  const added = {
    id: 'design',
    agentId: 'guest-design',
    name: 'Check accessibility and tap targets on compact layouts, including landscape windows',
    dependsOn: ['8'],
    workspace: { mode: 'new_worktree' },
    standIn: {
      id: 'guest-design',
      name: 'Art',
      icon: 'portrait:guest-1',
      specialty: 'Designer',
      instructions:
        'Art\nCheck keyboard focus and layout.\nGuardrails\nReport findings without edits.'
    }
  };
  const liveStages = () => (version === 1 ? stages : [...stages, added]);
  const steps = stages.slice(0, 7).map((s, i) => ({
    stage: s.id,
    agent: s.agentId,
    task: i === 3 ? 'task' : 'task' + i,
    child: 'worker' + i,
    attempt: 1,
    ms: 5600,
    started: new Date(Date.now() - (11 - i) * 60000).toISOString(),
    finished: i === 3 || i === 6 ? undefined : new Date(Date.now() - (9 - i) * 60000).toISOString(),
    summary: [
      'I mapped out the core operations, keyboard shortcuts and division by zero. The brief has the acceptance examples.',
      'I split the work into five pieces. Please use the same operation names in the controller and engine.',
      'The engine is ready. I covered rounding, negative inputs and division by zero.\n\n' +
        'Long details stay in the full report. '.repeat(12),
      '',
      'Markup and styles are in place. I tested narrow layouts down to 320px.',
      'Both keyboard and pointer controls use the same action handler.',
      'I need your input on the scripts before I can start the server.'
    ][i],
    files: [0, 0, 2, 0, 2, 1, 0][i],
    tokens: 320,
    status: i === 3 ? 'running' : i === 6 ? 'waiting_user' : 'completed'
  }));
  const teamPosts: { id: string; role: 'you' | 'uuli'; at: string; text: string }[] = [];
  const messages: { text: string; team: { run: string; nonce: string } }[] = [];
  const preferences: (string | undefined)[] = [];
  let coordinating = false;
  const planChangedAt = new Date().toISOString();
  await page.route(origin + 'api/chats/demo', async (route) => {
    const request = route.request();
    if (request.method() !== 'POST') return route.abort();
    const message = request.postDataJSON();
    messages.push(message);
    preferences.push(request.headers()['prefer']);
    if (messages.length === 1) return route.abort();
    coordinating = true;
    if (!teamPosts.length)
      teamPosts.push({
        id: 'parent-line',
        role: 'you',
        text: message.text,
        at: new Date().toISOString()
      });
    return route.fulfill({ status: 202, json: { accepted: 'parent-line' } });
  });
  await page.route(origin + 'api/agents?folder=*', (r) =>
    r.fulfill({
      json: [
        {
          id: 'b&c',
          parent: 'demo',
          managed: true,
          paths: true,
          child: 'worker3',
          title: 'Build a basic web calculator',
          stage: stages[3].name,
          goal: 'Verify all operations and keyboard shortcuts.',
          status: 'running',
          runstate: 'running',
          task: 'task',
          version,
          teamMessages: teamPosts.length,
          chain: liveStages().map((s) => s.name),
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
        version,
        stages: liveStages(),
        teamPosts,
        coordinating,
        steps,
        profiles: [],
        changes: [
          ...(version === 2
            ? [
                {
                  id: 'designer-added',
                  who: 'Uuli',
                  summary: 'Art joined the team as a designer.',
                  reason: 'Check the final app on narrow screens.',
                  outcome: 'applied',
                  at: planChangedAt
                }
              ]
            : []),
          {
            id: 'plan-a',
            who: 'Leo',
            summary: 'Added a keyboard check',
            reason: 'Check keyboard input before integration.',
            outcome: 'applied',
            at: new Date(Date.now() - 170000).toISOString()
          }
        ],
        events: [
          {
            kind: 'team_update',
            id: 'progress',
            at: new Date(Date.now() - 50000).toISOString(),
            payload: {
              from: '3',
              message: 'I’m checking the keyboard shortcuts against the engine now.'
            }
          },
          {
            kind: 'team_message',
            id: 'engine-note',
            at: new Date(Date.now() - 55000).toISOString(),
            payload: {
              from: '2',
              to: '3',
              text: '**@Byte** Import **calculate** from `engine.mjs`'
            }
          }
        ]
      }
    })
  );
  await page.evaluate(async (agents) => {
    const url = '/fixture.js';
    const { mount, unmount, Activity, WorkerNav, navigate } = await import(url);
    document.documentElement.classList.add('dark');
    const folder = new URL(location.href).searchParams.get('folder');
    const activity = () =>
      mount(Activity, {
        target: document.body,
        props: { folder, library: { agents } }
      });
    let view = activity();
    document.addEventListener('click', async (e) => {
      const link = e.target instanceof Element && e.target.closest('a');
      if (!link) return;
      const next = new URL(link.href);
      const child = next.pathname === '/chats/worker3';
      if (!child && !next.searchParams.has('run')) return;
      e.preventDefault();
      navigate(next);
      await unmount(view);
      view = child
        ? mount(WorkerNav, {
            target: document.body,
            props: {
              run: {
                id: 'b&c',
                folder,
                parent: 'demo',
                stages: [
                  {
                    name: 'Acceptance test suite',
                    attempts: [
                      {
                        taskId: 'task',
                        child: 'worker3',
                        attempt: 1,
                        status: 'running',
                        agent: 'Byte'
                      }
                    ]
                  }
                ]
              },
              id: 'worker3'
            }
          })
        : activity();
    });
  }, agents);
  await page.getByRole('heading', { name: 'Team chat' }).waitFor();
  await page.getByRole('heading', { name: 'Team progress' }).waitFor();
  await page.getByRole('group', { name: 'Workflow paths' }).waitFor();
  const team = page.getByRole('region', { name: 'Team chat' });
  const paths = page.getByRole('group', { name: 'Workflow paths' });
  const note = team.getByRole('article').filter({ hasText: 'Import calculate from engine.mjs' });
  await note.waitFor();
  assert.match(await note.innerText(), /3a · Calculator engine/);
  assert.match(await note.innerText(), /3b · Acceptance test suite/);
  assert.equal(await note.locator('strong').last().innerText(), 'calculate');
  assert.equal(await note.locator('code').innerText(), 'engine.mjs');
  const mention = note.getByRole('link', { name: '@Byte (3b)' });
  assert.equal(await mention.getAttribute('href'), '/chats/worker3');
  assert.equal(
    await note.getByRole('link', { name: 'Byte', exact: true }).getAttribute('href'),
    '/chats/worker2'
  );
  const progress = team.getByText(/I’m checking the keyboard shortcuts/);
  await progress.waitFor();
  const workerStatus = team.getByRole('group', { name: 'Worker activity · Byte (3b)' });
  const activity = workerStatus.getByRole('status');
  await activity.getByText('Running').waitFor();
  await team
    .getByRole('article')
    .filter({ hasText: 'I’m checking the keyboard shortcuts' })
    .waitFor();
  const simulate = async (text: string, post?: string) =>
    page.evaluate(
      async ({ text, post }) => {
        const url = '/fixture.js';
        const { chats } = await import(url);
        // Supply the active worker's stream directly, without a real chat backend.
        Object.defineProperty(window, 'EventSource', { value: undefined, configurable: true });
        chats.thinking.worker3 = true;
        chats.progress.worker3 = {
          steps: [{ kind: 'tool', text, at: 0 }],
          updates: post ? [{ text: post, at: 0, provider: 'codex' }] : [],
          draft: 'Not posted'
        };
      },
      { text, post }
    );
  await simulate('Thinking it over');
  await activity.getByText('Thinking it over').waitFor();
  await workerStatus.getByRole('button', { name: 'Brief' }).click();
  await workerStatus.getByText('Verify all operations and keyboard shortcuts.').waitFor();
  await simulate('Using tools');
  await activity.getByText('Using tools').waitFor();
  assert.equal(await workerStatus.locator('time').count(), 0);
  assert.equal(
    await team
      .getByRole('article')
      .filter({ hasText: /Thinking it over|Using tools/ })
      .count(),
    0
  );
  assert.equal(
    await workerStatus.getByRole('link', { name: 'Open chat' }).getAttribute('href'),
    '/chats/worker3'
  );
  await workerStatus.getByRole('button', { name: 'Brief' }).click();
  await workerStatus.scrollIntoViewIfNeeded();
  if (process.env.UULI_TEAM_PREVIEW)
    await page.screenshot({ path: process.env.UULI_TEAM_PREVIEW + '-live.png' });
  await simulate('Running checks', 'Thinking it over');
  const posted = team.getByRole('article').filter({ hasText: 'Thinking it over' });
  await posted.getByText('Thinking it over', { exact: true }).waitFor();
  await posted
    .getByRole('status')
    .getByText(/Running checks/)
    .waitFor();
  assert.equal(await workerStatus.count(), 0);
  assert.equal(await team.getByText('Not posted').count(), 0);
  await simulate('Thinking it over');
  await workerStatus.waitFor();
  await paths.getByRole('button', { name: /Step details · 3b/ }).click();
  await paths.getByRole('button', { name: 'Show in team chat' }).click();
  assert(await workerStatus.evaluate((el) => el === document.activeElement));
  await progress.scrollIntoViewIfNeeded();
  const timeline = await team.innerText();
  assert(timeline.indexOf('Import calculate') < timeline.indexOf('I’m checking'));
  assert.match(timeline, /updated the plan/);
  assert(!timeline.includes('Long details'));
  if (process.env.UULI_TEAM_PREVIEW)
    await page.screenshot({ path: process.env.UULI_TEAM_PREVIEW + '-dark.png' });
  const composer = team.getByRole('textbox', { name: 'Message the team' });
  const submit = team.getByRole('button', { name: 'Send', exact: true });
  assert.equal(await team.getByRole('combobox', { name: 'Message recipient' }).count(), 0);
  assert(await submit.isDisabled());
  await composer.fill('Could you double-check the keyboard shortcut?');
  assert.equal(
    await paths
      .getByRole('link', { name: /Open chat · 3a.*Calculator engine/ })
      .getAttribute('href'),
    '/chats/worker2'
  );
  await paths.getByRole('button', { name: /3a.*Calculator engine/ }).click();
  await paths.getByRole('button', { name: 'Show in team chat' }).click();
  const engine = team.getByRole('article').filter({ hasText: 'The engine is ready' });
  assert(await engine.evaluate((el) => el === document.activeElement));
  await engine.getByText('Read more').click();
  assert.match(await engine.innerText(), /Long details/);
  assert.equal(
    await engine.getByRole('link', { name: '2 changed files' }).getAttribute('href'),
    '/chats/worker2'
  );
  const position = await team.locator('.feed').evaluate((el) => el.scrollTop);
  await paths.getByRole('link', { name: /Open chat · 3b.*Acceptance/ }).click();
  await back.click();
  await engine.waitFor();
  assert.match(await engine.innerText(), /Long details/);
  assert.equal(
    await team.getByRole('textbox').inputValue(),
    'Could you double-check the keyboard shortcut?'
  );
  assert(Math.abs((await team.locator('.feed').evaluate((el) => el.scrollTop)) - position) < 4);
  await page.setViewportSize({ width: 366, height: 760 });
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.evaluate(() => document.documentElement.classList.remove('dark'));
  await workerStatus.scrollIntoViewIfNeeded();
  assert(await workerStatus.evaluate((el) => el.scrollWidth <= el.clientWidth));
  if (process.env.UULI_TEAM_PREVIEW)
    await page.screenshot({ path: process.env.UULI_TEAM_PREVIEW + '-narrow-live.png' });
  await mention.scrollIntoViewIfNeeded();
  if (process.env.UULI_TEAM_PREVIEW)
    await page.screenshot({
      path: process.env.UULI_TEAM_PREVIEW + '-light.png',
      animations: 'disabled'
    });
  await mention.click();
  await page.waitForURL(origin + 'chats/worker3');
  await back.click();
  await mention.waitFor();
  assert(
    await mention.evaluate(
      (el) =>
        el.getBoundingClientRect().bottom <= el.closest('.feed')!.getBoundingClientRect().bottom
    )
  );
  await page.getByRole('button', { name: /Step 3b of 5/ }).click();
  await paths.getByRole('button', { name: /3e.*Package scripts/ }).click();
  assert(await paths.evaluate((el) => el.scrollWidth <= el.clientWidth));
  if (process.env.UULI_TEAM_PREVIEW)
    await page.screenshot({
      path: process.env.UULI_TEAM_PREVIEW + '-rail.png',
      animations: 'disabled'
    });
  await page.getByRole('button', { name: /Step 3b of 5/ }).click();
  await page.evaluate(() => document.documentElement.classList.add('dark'));
  await page.setViewportSize({ width: 1400, height: 850 });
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
  await page.keyboard.press('Escape');
  await overview.waitFor({ state: 'hidden' });
  await page.setViewportSize({ width: 1100, height: 930 });
  version = 2;
  await paths.getByRole('button', { name: /Check accessibility.*Art/ }).waitFor({ timeout: 12000 });
  await team.getByText(/Art joined/).waitFor();
  assert.equal(
    await team.getByRole('textbox').inputValue(),
    'Could you double-check the keyboard shortcut?'
  );
  await page.evaluate(() => document.documentElement.classList.remove('dark'));
  const latest = team.getByRole('button', { name: 'Jump to latest' });
  if (await latest.isVisible()) await latest.click();
  await paths.getByRole('button', { name: /Check accessibility.*Art/ }).scrollIntoViewIfNeeded();
  await paths.getByRole('button', { name: /Check accessibility.*Art/ }).click();
  await page.evaluate(() => document.fonts.ready);
  if (process.env.UULI_TEAM_PREVIEW)
    await page.screenshot({ path: process.env.UULI_TEAM_PREVIEW + '-changed.png' });
  await paths.getByText('Temporary teammate').click();
  await paths.getByRole('button', { name: 'Keep in My agents' }).waitFor();
  await paths.getByRole('button', { name: /Check accessibility.*Art/ }).click();
  await team
    .locator('..')
    .locator('aside')
    .evaluate((el) => (el.scrollTop = 0));
  await composer.press('End');
  await composer.press('Shift+Enter');
  await composer.pressSequentially('Include a regression test.');
  assert.equal(messages.length, 0);
  const message = 'Could you double-check the keyboard shortcut?\nInclude a regression test.';
  assert.equal(await composer.inputValue(), message);
  const switchMap = page.getByRole('button', { name: 'Work map', exact: true });
  const workMap = page.getByRole('group', { name: 'Team work map' });
  assert.equal(await switchMap.getAttribute('aria-pressed'), 'false');
  await switchMap.click();
  await workMap.waitFor();
  assert.equal(await switchMap.getAttribute('aria-pressed'), 'true');
  await switchMap.click();
  await workMap.waitFor({ state: 'hidden' });
  assert.equal(await switchMap.getAttribute('aria-pressed'), 'false');
  assert.equal(await composer.inputValue(), message);
  await composer.press('Enter');
  await team
    .getByRole('alert')
    .filter({ hasText: /confirm delivery/ })
    .waitFor();
  assert.equal(await composer.inputValue(), message);
  assert.equal(await team.getByRole('heading', { name: 'You', exact: true }).count(), 0);
  await submit.click();
  await team.getByText('Uuli is coordinating…').waitFor();
  assert.equal(await composer.inputValue(), '');
  assert.equal(messages.length, 2);
  const nonce = messages[0].team.nonce;
  assert.match(nonce, /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i);
  assert.deepEqual(messages[1], { text: message, team: { run: 'b&c', nonce } });
  assert.deepEqual(messages[1], messages[0]);
  assert.deepEqual(preferences, ['respond-async', 'respond-async']);
  const sentPost = team.getByRole('article').filter({ hasText: 'Include a regression test.' });
  await sentPost.getByRole('heading', { name: 'You' }).waitFor();
  assert.equal(page.url(), destination);
  if (process.env.UULI_TEAM_PREVIEW)
    await page.screenshot({
      path: process.env.UULI_TEAM_PREVIEW + '-sent.png',
      animations: 'disabled'
    });
  // The queue can empty before the next message count change.
  coordinating = false;
  await team.getByText('Uuli is coordinating…').waitFor({ state: 'hidden', timeout: 12000 });
  const reply =
    'Correct. **2 + 3 × 4 = 14.**\n\nI asked @Byte (3b) to verify the shortcut and cover it in the acceptance suite. Use `@Byte (3b)` in chat.';
  teamPosts.push({ id: 'parent-answer', role: 'uuli', text: reply, at: new Date().toISOString() });
  const answer = team.getByRole('article').filter({ hasText: 'cover it in the acceptance suite.' });
  await answer.getByRole('heading', { name: 'Uuli' }).waitFor({ timeout: 12000 });
  assert.equal(await answer.locator('strong').innerText(), '2 + 3 × 4 = 14.');
  assert.equal(await answer.locator('code').innerText(), '@Byte (3b)');
  assert.equal(await answer.locator('code a').count(), 0);
  assert.equal(await sentPost.count(), 1);
  assert.equal(await team.getByText('Uuli is coordinating…').count(), 0);
  assert.equal(
    await answer.getByRole('link', { name: '@Byte (3b)' }).getAttribute('href'),
    '/chats/worker3'
  );
  assert.equal(page.url(), destination);
  await page.evaluate(() => document.documentElement.classList.add('dark'));
  if (process.env.UULI_TEAM_PREVIEW)
    await page.screenshot({
      path: process.env.UULI_TEAM_PREVIEW + '-reply.png',
      animations: 'disabled'
    });
  await page.setViewportSize({ width: 366, height: 760 });
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await answer.scrollIntoViewIfNeeded();
  if (process.env.UULI_TEAM_PREVIEW)
    await page.screenshot({
      path: process.env.UULI_TEAM_PREVIEW + '-reply-narrow.png',
      animations: 'disabled'
    });
  // Seven workers share one changed starting copy. Review and approve it once.
  const recoveryTasks = Array.from({ length: 7 }, (_, i) => 'start-' + i);
  const shared = [
    { id: 'source', name: 'Combine components', dependsOn: [], agentId: 'builtin-reviewer' },
    ...recoveryTasks.map((id, i) => ({
      id,
      name: [
        'Keyboard navigation',
        'Edit controls',
        'History',
        'Formatting',
        'Accessibility',
        'Layout',
        'Regression tests'
      ][i],
      agentId: 'builtin-builder',
      dependsOn: ['source']
    }))
  ];
  const paused = {
    id: 'b&c',
    parent: 'demo',
    managed: true,
    paths: true,
    title: 'Add calculator history',
    stage: shared[1].name,
    status: 'interrupted',
    runstate: 'interrupted',
    task: recoveryTasks[0],
    version: 3,
    chain: shared.map((s) => s.name),
    idx: 1,
    started: new Date().toISOString(),
    tokens: '0',
    agent: 'builtin-builder',
    cli: 'codex',
    child: 'worker-0'
  };
  const decisions: { decision: string; integration?: unknown }[] = [];
  let recoveryProblem = '';
  let rejectReview = false;
  await page.route(origin + 'api/agents?folder=*', (r) => r.fulfill({ json: [paused] }));
  await page.route(origin + 'api/agents?details=start-0', (r) =>
    r.fulfill({
      json: {
        version: 3,
        stages: shared,
        profiles: [],
        events: [],
        steps: [
          {
            stage: 'source',
            task: 'earlier',
            agent: 'builtin-reviewer',
            status: 'completed',
            summary:
              'The core controls are ready. I combined the changes and checked the new layout.',
            attempt: 1
          },
          ...recoveryTasks.map((task, i) => ({
            stage: task,
            task,
            child: 'worker-' + i,
            agent: 'builtin-builder',
            status: 'interrupted',
            summary: 'Repeated worker warning',
            attempt: 1
          }))
        ],
        integration: {
          task: 'shared-task',
          digest: 'reviewed-copy',
          recovery: {
            source: shared[0].name,
            sourceChat: 'original-chat',
            tasks: recoveryTasks,
            count: 7,
            problem: recoveryProblem || undefined
          },
          files: recoveryProblem
            ? []
            : [
                {
                  name: 'src/history.js',
                  before: 'export const limit = 5;\n',
                  text: 'export const limit = 20;\n',
                  why: null
                },
                {
                  name: 'src/controls.css',
                  before: null,
                  text: '.controls { display: grid; }',
                  why: null
                }
              ]
        }
      }
    })
  );
  await page.route(origin + 'api/agents', (r) => {
    if (rejectReview)
      return r.fulfill({ status: 409, json: { error: 'Starting files changed again' } });
    decisions.push(r.request().postDataJSON());
    return r.fulfill({ json: { ok: true } });
  });
  const reviewStyles = String(styles.source);
  async function showTeam() {
    await page.goto(destination);
    await page.addStyleTag({ content: reviewStyles });
    await page.evaluate(async (agents) => {
      const url = '/fixture.js';
      const { mount, Activity } = await import(url);
      document.documentElement.classList.add('dark');
      mount(Activity, {
        target: document.body,
        props: { folder: 'my folder', library: { agents } }
      });
    }, agents);
  }
  await page.setViewportSize({ width: 1250, height: 800 });
  await showTeam();
  const recovery = team.getByRole('region', { name: 'Shared starting copy' });
  const openFiles = recovery.getByRole('button', { name: 'Review starting files' });
  await recovery.getByRole('heading', { name: '7 steps paused before starting' }).waitFor();
  assert.equal(await team.getByText('Repeated worker warning').count(), 0);
  assert.equal(await openFiles.count(), 1);
  await team.getByText(/The core controls are ready/).waitFor();
  if (process.env.UULI_TEAM_PREVIEW)
    await page.screenshot({
      path: process.env.UULI_TEAM_PREVIEW + '-paused.png',
      animations: 'disabled'
    });
  await openFiles.click();
  const resumeDialog = page.getByRole('dialog', { name: paused.title });
  const resumeSteps = resumeDialog.getByRole('button', { name: 'Resume 7 steps' });
  assert(await resumeSteps.isDisabled());
  assert.equal(await resumeDialog.locator('pre').count(), 0);
  await resumeDialog.getByText('src/history.js').click();
  await resumeDialog.getByText(/-export const limit = 5/).waitFor();
  await resumeDialog.getByText(/\+export const limit = 20/).waitFor();
  await resumeDialog.getByText('src/controls.css').click();
  await resumeDialog.getByText(/display: grid/).waitFor();
  const useFiles = resumeDialog.getByRole('checkbox', { name: /Use these exact files/ });
  await useFiles.check();
  if (process.env.UULI_TEAM_PREVIEW)
    await resumeDialog.screenshot({
      path: process.env.UULI_TEAM_PREVIEW + '-files.png',
      animations: 'disabled'
    });
  await page.keyboard.press('Escape');
  await resumeDialog.waitFor({ state: 'detached' });
  assert.equal(decisions.length, 0);
  await page.setViewportSize({ width: 356, height: 720 });
  assert(await recovery.evaluate((el) => el.scrollWidth <= el.clientWidth));
  await openFiles.click();
  assert(await resumeSteps.isDisabled());
  await useFiles.check();
  assert(await resumeDialog.evaluate((el) => el.scrollWidth <= el.clientWidth));
  if (process.env.UULI_TEAM_PREVIEW)
    await resumeDialog.screenshot({
      path: process.env.UULI_TEAM_PREVIEW + '-files-narrow.png',
      animations: 'disabled'
    });
  await resumeSteps.click();
  await resumeDialog.waitFor({ state: 'detached' });
  assert.equal(decisions.length, 1);
  assert.equal(decisions[0].decision, 'resume');
  assert.deepEqual(decisions[0].integration, { task: 'shared-task', digest: 'reviewed-copy' });
  rejectReview = true;
  await openFiles.click();
  await useFiles.check();
  await resumeSteps.click();
  await resumeDialog.getByRole('alert').waitFor();
  assert(await resumeSteps.isDisabled());
  await page.keyboard.press('Escape');
  await resumeDialog.waitFor({ state: 'detached' });
  rejectReview = false;
  recoveryProblem =
    'A file is no longer available. Check the original steps before starting again.';
  await openFiles.click();
  await resumeDialog.getByText(recoveryProblem).waitFor();
  assert(await resumeSteps.isDisabled());
  await showTeam();
  await recovery.getByText(/A file is no longer available/).waitFor();
  assert.equal(await openFiles.count(), 0);
  assert.equal(
    await recovery.getByRole('link', { name: 'Open chat' }).getAttribute('href'),
    '/chats/original-chat'
  );
  await recovery.getByText('Stop run').click();
  const stopped = page.waitForResponse(origin + 'api/agents');
  await recovery.getByRole('button', { name: 'Confirm stop' }).click();
  await stopped;
  assert.equal(decisions.at(-1)?.decision, 'cancel');
  // A large expansion should reveal the active worker in either layout.
  await page.goto(origin);
  await page.addStyleTag({ content: String(styles.source) });
  await page.evaluate(async () => {
    const url = '/fixture.js';
    const { mount, WorkerNav } = await import(url);
    document.body.style.blockSize = '100dvh';
    mount(WorkerNav, {
      target: document.body,
      props: {
        id: 'worker-34',
        run: {
          id: 'big',
          parent: 'original',
          runstate: 'running',
          idx: 34,
          stages: Array.from({ length: 40 }, (_, i) => ({
            name: 'Acceptance tests · Input validation for keyboard users',
            agent: 'Byte',
            icon: 'portrait:builder',
            after: i === 0 ? [] : i === 1 ? [1] : [2],
            attempts: [
              {
                child: 'worker-' + i,
                attempt: 1,
                taskId: 'task-' + i,
                status: 'running',
                agent: 'Byte'
              }
            ]
          }))
        }
      }
    });
  });
  await planButton.click();
  const checkSelected = async () => {
    await activePass.waitFor();
    assert.match(await activePass.innerText(), /3ag\./);
    await page.waitForFunction(() => {
      const selected = document.querySelector('nav[aria-label="Agent chats"] [aria-current]');
      const bounds = selected?.getBoundingClientRect();
      return (
        bounds &&
        document.elementFromPoint(bounds.x + 8, bounds.y + 8)?.closest('[aria-current]') ===
          selected
      );
    });
    assert(await menu.evaluate((el) => el.scrollWidth <= el.clientWidth));
  };
  await checkSelected();
  await page.setViewportSize({ width: 980, height: 610 });
  await drawer.waitFor({ state: 'detached' });
  await checkSelected();
  // Each design or engineering branch owns half the builds. Only the join takes all four.
  async function checkoutMap(count: number) {
    const jobs = ['Order lock', 'Retry tests', 'Button states', 'Keyboard flow'];
    const builders = Array.from({ length: count }, (_, i) => ({
      id: 'build-' + i,
      agentId: 'builtin-builder',
      name:
        jobs[i] ??
        'Acceptance tests for a delayed checkout response on mobile devices, case ' + (i + 1),
      dependsOn: [i < count / 2 ? 'logic' : 'design']
    }));
    const plan = [
      { id: 'brief', name: 'Write brief', agentId: 'builtin-pm', dependsOn: [] },
      { id: 'logic', name: 'Plan changes', agentId: 'builtin-architect', dependsOn: ['brief'] },
      {
        id: 'design',
        name: 'Design flow',
        agentId: 'guest-design',
        standIn: { ...added.standIn, icon: 'portrait:guest-24' },
        dependsOn: ['brief']
      },
      ...builders,
      {
        id: 'join',
        name: 'Combine work',
        agentId: 'builtin-architect',
        dependsOn: builders.map((b) => b.id),
        integrate: true
      },
      { id: 'review', name: 'Review fix', agentId: 'builtin-reviewer', dependsOn: ['join'] }
    ];
    const tasks = plan.slice(0, -2).map((s, i) => ({
      stage: s.id,
      agent: s.agentId,
      task: 'map-' + s.id,
      child: 'chat-' + s.id,
      attempt: 1,
      status: i < 4 ? 'completed' : i === 6 ? 'waiting_user' : 'running',
      started: new Date(Date.now() - (10 - Math.min(i, 8)) * 60000).toISOString(),
      summary:
        [
          'A second click should never place another order. Keep the cart intact if checkout fails.',
          'I split the fix into the order lock and retry tests.',
          'The button now has a pending state and a clear way to retry.',
          'The order lock is ready. I verified two clicks produce one request.',
          'I’m checking what happens when a request times out.',
          'I’m connecting the button to the order lock.',
          'Should we return focus to the retry button?'
        ][i] ?? ''
    }));
    const current = tasks[4];
    await page.route(origin + 'api/agents?folder=*', (r) =>
      r.fulfill({
        json: [
          {
            id: 'b&c',
            parent: 'demo',
            managed: true,
            paths: true,
            child: current.child,
            title: 'Fix double orders at checkout',
            stage: plan[4].name,
            goal: 'Test the retry path after a timeout.',
            status: current.status,
            runstate: 'running',
            task: current.task,
            version: 1,
            chain: plan.map((s) => s.name),
            idx: 4,
            started: tasks[0].started,
            tokens: '15600',
            agent: current.agent,
            cli: 'codex'
          }
        ]
      })
    );
    await page.route(origin + 'api/agents?details=' + current.task, (r) =>
      r.fulfill({
        json: {
          version: 1,
          stages: plan,
          steps: tasks,
          profiles: [],
          events: []
        }
      })
    );
    await showTeam();
    await switchMap.click();
    await workMap.waitFor();
  }
  async function mapShot(name: string) {
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    if (process.env.UULI_PORTRAIT_MAP)
      await page.screenshot({
        path: process.env.UULI_PORTRAIT_MAP + '-' + name + '.png',
        animations: 'disabled'
      });
  }
  const collapse = page.getByRole('button', { name: /Collapse parallel steps/ });
  const expand = page.getByRole('button', { name: /Expand parallel steps/ });
  const nodes = workMap.locator('button[aria-pressed]');
  const edges = workMap.locator('svg [data-edge]');
  await page.setViewportSize({ width: 1440, height: 920 });
  await checkoutMap(4);
  assert.equal(await nodes.count(), 9);
  assert.equal(await edges.count(), 11);
  assert(
    await edges.evaluateAll((items) =>
      items.every((el) => (el as SVGGeometryElement).getTotalLength() > 0)
    )
  );
  const design = workMap.getByRole('button', { name: /2b.*Art/ });
  const retryTests = workMap.getByRole('button', { name: /3b.*Byte/ });
  assert.match((await design.getAttribute('aria-label')) ?? '', /Design flow/);
  assert.match((await retryTests.getAttribute('aria-label')) ?? '', /Retry tests/);
  assert.match((await retryTests.getAttribute('aria-label')) ?? '', /Running/);
  const reviewStep = workMap.getByRole('button', { name: /5.*Scout/ });
  assert.match((await reviewStep.getAttribute('aria-label')) ?? '', /Upcoming/);
  await retryTests.click();
  assert.equal(await retryTests.getAttribute('aria-pressed'), 'true');
  const selectedStep = page.getByRole('group', { name: 'Selected step' });
  const openSelected = selectedStep.getByRole('link', { name: 'Open chat', exact: true });
  assert.equal(await openSelected.getAttribute('href'), '/chats/chat-build-1');
  await mapShot('desktop-dark');
  await reviewStep.focus();
  await reviewStep.press('Enter');
  assert.equal(await reviewStep.getAttribute('aria-pressed'), 'true');
  assert.equal(await openSelected.count(), 0);
  await collapse.click();
  await expand.waitFor();
  assert.equal(await edges.count(), 6);
  assert.equal(await retryTests.count(), 0);
  await mapShot('folded');
  await expand.click();
  await design.click();
  assert.equal(await design.getAttribute('aria-pressed'), 'true');
  assert.equal(await openSelected.getAttribute('href'), '/chats/chat-design');
  await page.evaluate(() => document.documentElement.classList.remove('dark'));
  await mapShot('desktop-light');
  await page.setViewportSize({ width: 390, height: 844 });
  await mapShot('narrow-light');
  await page.evaluate(() => document.documentElement.classList.add('dark'));
  await retryTests.click();
  assert.equal(await openSelected.getAttribute('href'), '/chats/chat-build-1');
  await mapShot('narrow-dark');
  await reviewStep.click();
  assert.equal(await reviewStep.getAttribute('aria-pressed'), 'true');
  assert.match(await selectedStep.innerText(), /Scout · Review fix/);
  await retryTests.click();
  await selectedStep.getByRole('button', { name: 'Show in Team chat' }).click();
  await workMap.waitFor({ state: 'hidden' });
  await page
    .locator('[data-post]:focus')
    .filter({ hasText: 'I’m checking what happens when a request times out.' })
    .waitFor();
  await switchMap.click();
  assert.equal(await retryTests.getAttribute('aria-pressed'), 'true');
  await page.route(origin + 'chats/chat-build-1', (r) =>
    r.fulfill({ contentType: 'text/html', body: 'Agent chat' })
  );
  await openSelected.click();
  await page.waitForURL(origin + 'chats/chat-build-1');
  await page.setViewportSize({ width: 1130, height: 800 });
  await checkoutMap(40);
  const lateWorker = workMap.getByRole('button', { name: /3an.*Byte/ });
  const nextSteps = workMap.getByRole('button', { name: /Next steps/ });
  const prevSteps = workMap.getByRole('button', { name: /Previous steps/ });
  assert.ok((await nodes.count()) < 45);
  await nextSteps.click();
  await prevSteps.click();
  await workMap.getByRole('button', { name: /3a .*Byte/ }).waitFor();
  for (let i = 0; i < 20 && !(await lateWorker.count()); i++) await nextSteps.click();
  assert.equal(await nextSteps.count(), 0);
  await lateWorker.click();
  assert.equal(await openSelected.getAttribute('href'), '/chats/chat-build-39');
  await mapShot('large');
  await collapse.click();
  await expand.waitFor();
  await switchMap.click();
  await composer.waitFor();
  await mapShot('off');
  assert.deepEqual(errors, []);
  console.log(
    'Verified editing, save, reopen, out-of-order progress, parallel numbering, folding and navigating the work map, shared starting copies, Auto and undo, launch approval, folder saves, first-chat setup, watch links, switching workers, numbered mentions, live activity separate from posts, return to team chat, direct send, retry, the parent reply and the run overview.'
  );
} finally {
  await browser.close();
}
