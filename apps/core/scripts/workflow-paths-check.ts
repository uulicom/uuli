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
import { envelopeSchema } from '#lib/server/workflows/envelope.ts';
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
        if (id === './results-fixture.svelte') return root + 'results-fixture.svelte';
      },
      load(id) {
        if (id === root + 'results-fixture.svelte')
          return `
            <script>
              import Results from './src/lib/chats/WorkResults.svelte';
              import { PreviewTabs, setPreviewTabs } from './src/lib/chats/preview-tabs.svelte.ts';
              let props = $props();
              const tabs = new PreviewTabs();
              setPreviewTabs(tabs);
              const openApp = tabs.openApp.bind(tabs);
              tabs.openApp = (value) => {
                openApp(value);
                document.body.dataset.preview = JSON.stringify(value);
                document.body.dataset.opened = String(Number(document.body.dataset.opened || 0) + 1);
                document.body.dataset.tabs = String(tabs.tabs.length);
              };
            </script>
            <svelte:window onswitchtool={() => tabs.showRight('changes')} />
            <Results {...props} />
          `;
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
      export {default as Results} from './results-fixture.svelte';
      export {default as Invite} from './src/lib/chats/AgentInvite.svelte';
      export {withCards} from './src/lib/chats/timeline.ts';
      export {default as WorkerNav} from './src/lib/chats/StageStrip.svelte';
      export {default as WatchWork} from './src/lib/chats/WatchWork.svelte';
      export {default as Activity} from './src/lib/chats/MissionControl.svelte';
      export {default as TeamPanel} from './src/lib/chats/TeamPanel.svelte';
      export {teamDraftsKey} from './src/lib/chats/team-feed.ts';
      export {default as ReviewFiles} from './src/lib/chats/IntegrationReview.svelte';
      export {default as FirstChatSetup} from './src/lib/chats/FirstChatSetup.svelte';
      export {default as Settings} from './src/lib/chats/FolderSettings.svelte';
      export {platform} from './src/lib/platform.svelte.ts';
      export {default as Card} from './src/lib/permits/HandoffCard.svelte';
      export {default as Parallel} from './src/lib/chats/ParallelChats.svelte';
      export {default as AgentPlan} from './src/lib/chats/AgentPlan.svelte';
      export {default as Question} from './src/lib/permits/QuestionCard.svelte';
      export {default as Usage} from './src/lib/chats/WorkflowUsage.svelte';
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
    title: 'Build a web calculator',
    developer: 'isolated',
    provider: 'Codex',
    project: '~/Code/fixture',
    envelope: {
      version: 1,
      project: { path: '~/Code/fixture', baseBranch: 'main' },
      posture: 'auto_worktree',
      approvedProviders: [
        { cli: 'codex', profileId: 'fixture' },
        { cli: 'claude', profileId: 'review' }
      ],
      allowLocalPreviews: true,
      maxConcurrency: 3
    },
    providers: [
      { cli: 'codex', profileId: 'fixture', label: 'Default' },
      { cli: 'claude', profileId: 'review', label: 'Work' },
      { cli: 'claude', profileId: 'studio', label: 'Studio' },
      { cli: 'codex', profileId: 'secondary', label: 'Personal' }
    ],
    specialists: [
      ...agents.map((a) => ({
        id: a.id,
        role: a.role,
        label: a.name,
        instructions: a.instructions,
        icon: a.icon
      })),
      {
        id: 'inline-review',
        label: 'Claude',
        instructions: '',
        spec: { provider: 'claude', model: 'Opus', mode: 'plan' }
      }
    ],
    tasks: [
      {
        title: 'Define keyboard behavior',
        brief: 'Cover focus and keyboard shortcuts.',
        agentId: 'builtin-pm',
        cli: 'codex',
        profileId: 'fixture'
      },
      {
        title: 'Build the calculator',
        brief: 'Add a keyboard-friendly calculator with visible history.',
        agentId: 'builtin-builder',
        cli: 'codex',
        profileId: 'fixture'
      },
      {
        title: 'Review accessibility',
        brief: 'Test keyboard navigation and small screens.',
        agentId: 'inline-review',
        profileChoices: [
          { profileId: 'review', model: 'Opus' },
          { profileId: 'studio', model: 'Opus' }
        ],
        cli: 'claude',
        profileId: 'review'
      }
    ]
  };
  let saved: ReturnType<typeof definition.parse> | undefined;
  let handoffAnswers = 0;
  await page.route('**/*', async (route) => {
    const request = route.request(),
      url = request.url();
    if (url === origin)
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><html><body></body></html>'
      });
    if (url === origin + 'api/chats/demo/media/upload-demo-0')
      return route.fulfill({
        body: await readFile(root + 'static/favicon.svg'),
        contentType: 'image/svg+xml'
      });
    if (url === origin + 'api/permits/handoff-demo') {
      handoffAnswers++;
      return route.fulfill({ json: { ok: true, outcome: 'started' } });
    }
    if (url.startsWith(origin + 'api/agents?sidebar'))
      return route.fulfill({ json: { runs: [], waiting: [], summaries: [] } });
    if (url === origin + 'api/unfinished') return route.fulfill({ json: { ok: true } });
    if (url === origin + 'api/agents') {
      if (['launch', 'parallel', 'handoff', 'set_mode'].includes(request.postDataJSON().action))
        return route.fulfill({ json: { ok: true, parent: 'demo' } });
      saved = definition.parse(request.postDataJSON());
      compile(saved.stages, agents);
      return route.fulfill({ json: { ok: true } });
    }
    if (url === origin + 'claude-mark.svg' || url === origin + 'codex-mark.svg')
      return route.fulfill({
        body: await readFile(root + 'static/' + url.slice(origin.length)),
        contentType: 'image/svg+xml'
      });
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
                slot: 'workflow:fixture',
                destination: 'Garden',
                draft: { folder: 'fixture', prompt: '' },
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
  async function mountReview(
    chat: boolean,
    variant: 'saved' | 'parallel' | 'handoff' = 'saved',
    windows = false
  ) {
    await page.goto(origin);
    const css = output.find((c) => c.fileName.endsWith('.css'));
    assert(css?.type === 'asset');
    await page.addStyleTag({ content: String(css.source) });
    await page.evaluate(
      async ({ template, agents, batch, chat, variant, windows }) => {
        const url = '/fixture.js';
        const { mount, Card, Launch, Parallel, AgentPlan, platform } = await import(url);
        await platform.load(async () =>
          Response.json(
            windows
              ? {
                  os: 'win32',
                  worktreeDesktop: true,
                  features: {
                    'team-git': {
                      available: false,
                      reason: 'Team projects are unavailable on Windows.'
                    }
                  }
                }
              : { os: 'darwin', features: {}, macDesktop: true }
          )
        );
        const props = chat
          ? { ask: { id: 'handoff-demo', code: 'fixture', chat: 'demo' }, batch }
          : {
              folder: 'fixture',
              library: {
                project: '~/Code/fixture',
                canElevate: true,
                maxWorkers: 3,
                workflows: [template],
                profiles: [{ id: 'fixture', cli: 'codex', label: 'Default' }],
                agents
              },
              close: () => {},
              started: () => {},
              selected: agents.slice(0, 2),
              brief: 'Build a keyboard-friendly calculator.',
              parent: 'demo',
              done: () => {},
              edit: () => {}
            };
        if (chat) document.body.style.cssText = 'max-inline-size:720px;margin:0 auto;padding:16px';
        mount(
          chat
            ? Card
            : variant === 'parallel'
              ? Parallel
              : variant === 'handoff'
                ? AgentPlan
                : Launch,
          { target: document.body, props }
        );
      },
      { template, agents, batch, chat, variant, windows }
    );
    if (chat && !windows) {
      const customize = page.getByText('Customize teammates & access', { exact: true });
      if (await customize.isVisible()) await customize.click();
    }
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
  const launch = page.getByRole('button', { name: 'Approve & start' });
  const access = page.getByRole('combobox', { name: 'Team access' });
  const mode = async (name: string) => {
    await access.click();
    await page.getByRole('option', { name, exact: true }).click();
  };
  const automatic = 'Auto in isolated copies';
  const previews = page.getByRole('switch', { name: 'Local previews' });
  await mode(automatic);
  if (process.env.UULI_TEAM_PREVIEW)
    await page.screenshot({
      animations: 'disabled',
      path: process.env.UULI_TEAM_PREVIEW + '-saved.png'
    });
  const presetRequest = page.waitForRequest(
    (r) => r.url() === origin + 'api/agents' && r.method() === 'POST'
  );
  await launch.click();
  const preset = (await presetRequest).postDataJSON();
  assert.equal(preset.action, 'launch');
  assert.equal(envelopeSchema.parse(preset.envelope).posture, 'auto_worktree');
  assert.deepEqual(preset.envelope.approvedProviders, [{ cli: 'codex', profileId: 'fixture' }]);
  assert.equal(preset.envelope.project.baseBranch, 'HEAD');
  for (const variant of ['parallel', 'handoff'] as const) {
    await mountReview(false, variant);
    if (variant === 'parallel') {
      await page.getByLabel('Task 1', { exact: true }).fill('Add keyboard controls.');
      await page.getByLabel('Task 2', { exact: true }).fill('Test small screens.');
    }
    await mode(automatic);
    if (process.env.UULI_TEAM_PREVIEW)
      await page.screenshot({
        animations: 'disabled',
        path: process.env.UULI_TEAM_PREVIEW + '-' + variant + '.png'
      });
    const request = page.waitForRequest(
      (r) => r.url() === origin + 'api/agents' && r.method() === 'POST'
    );
    await launch.click();
    const data = (await request).postDataJSON();
    assert.equal(data.action, variant);
    assert.equal(data.tasks.length, 2);
    assert.deepEqual(
      data.tasks.map((t: { mode: string }) => t.mode),
      ['auto', 'auto']
    );
    assert.equal(envelopeSchema.parse(data.envelope).posture, 'auto_worktree');
    assert.deepEqual(data.envelope.approvedProviders, [{ cli: 'codex', profileId: 'fixture' }]);
  }
  batch.tasks[2].reviewedProfile = 'review';
  for (const variant of ['saved', 'parallel', 'handoff', 'chat'] as const) {
    await mountReview(variant === 'chat', variant === 'chat' ? 'saved' : variant, true);
    await page.getByText('Team projects are unavailable on Windows.').waitFor();
    assert(
      await (
        variant === 'saved' ? page.getByRole('button', { name: 'Review and start' }) : launch
      ).isDisabled()
    );
  }
  delete batch.tasks[2].reviewedProfile;
  batch.references = [
    { marker: '[#Image 1]', sent: '2026-01-02T08:00:00Z', current: true, image: 'upload-demo-0' },
    { marker: '[#File 2]', sent: '2026-01-01T08:00:00Z', current: false }
  ];
  await mountReview(true);
  const fast = page.getByRole('switch', { name: 'Include future teammates', exact: true });
  assert(!(await fast.isChecked()));
  assert(await launch.isDisabled());
  const picture = page.getByRole('checkbox', { name: /Image 1/ });
  const priorFile = page.getByRole('checkbox', { name: /File 2/ });
  assert(await picture.isChecked());
  assert(await page.getByText('2 of 2 selected').isVisible());
  assert(await priorFile.isChecked());
  await priorFile.uncheck();
  await picture.uncheck();
  assert(await page.getByText('0 of 2 selected').isVisible());
  await picture.check();
  await priorFile.check();
  await access.getByText(automatic).waitFor();
  assert(await previews.isChecked());
  assert(await page.locator('summary').filter({ hasText: 'Review accessibility' }).isVisible());
  assert.equal(await page.getByLabel(/^Profile for /).count(), 1);
  const profile = page.getByRole('combobox', { name: 'Profile for Review accessibility' });
  await profile.click();
  await page.getByRole('option', { name: 'Claude · Studio' }).click();
  await profile.getByText('Claude · Studio').waitFor();
  const card = page.locator('[data-approval="review"]');
  if (process.env.UULI_PROPOSAL_PREVIEW)
    await card.screenshot({ animations: 'disabled', path: process.env.UULI_PROPOSAL_PREVIEW });
  await page.evaluate(() => document.documentElement.classList.add('dark'));
  if (process.env.UULI_ADAPTIVE_CARD)
    await card.screenshot({ animations: 'disabled', path: process.env.UULI_ADAPTIVE_CARD });
  await page.getByText('Build the calculator', { exact: true }).click();
  assert(await page.getByText(/keyboard-friendly/).isVisible());
  await page.getByText('Build the calculator', { exact: true }).click();
  assert(await page.getByRole('heading', { name: 'Providers & limits' }).isVisible());
  const concurrency = page.getByRole('spinbutton', { name: 'At once' });
  await concurrency.fill('17');
  assert(await launch.isDisabled());
  assert(await page.getByRole('alert').isVisible());
  await concurrency.fill('4');
  await page.getByRole('spinbutton', { name: 'Minutes' }).fill('90');
  await page.getByRole('spinbutton', { name: 'Total workers' }).fill('2');
  assert(await launch.isDisabled());
  assert(await page.getByText('Allow at least 3 workers for this team.').isVisible());
  await page.getByRole('spinbutton', { name: 'Total workers' }).fill('12');
  const optional = page.getByRole('switch', { name: /Allow Codex.*Personal/ });
  assert(!(await optional.isChecked()));
  await optional.click();
  assert(await launch.isEnabled());
  if (process.env.UULI_TEAM_PREVIEW)
    await card.screenshot({
      animations: 'disabled',
      path: process.env.UULI_TEAM_PREVIEW + '-limits.png'
    });
  await page.setViewportSize({ width: 360, height: 1050 });
  assert(await card.evaluate((el) => el.scrollWidth <= el.clientWidth));
  if (process.env.UULI_TEAM_PREVIEW)
    await card.screenshot({
      animations: 'disabled',
      path: process.env.UULI_TEAM_PREVIEW + '-narrow.png'
    });
  await page.setViewportSize({ width: 1024, height: 890 });
  const sent = page.waitForRequest((r) => r.url().endsWith('permits/handoff-demo'));
  await launch.click();
  const selection = (await sent).postDataJSON().selection;
  assert.ok(reviewSelection(batch, selection));
  assert.deepEqual(selection.shareFiles, [0, 1]);
  assert.deepEqual(selection.taskProfiles, ['fixture', 'fixture', 'studio']);
  const scope = envelopeSchema.parse(selection.envelope);
  assert.deepEqual(scope.softBudget, { maxWorkers: 12, maxMinutes: 90 });
  assert.equal(scope.maxConcurrency, 4);
  assert.deepEqual(scope.approvedProviders, [
    { cli: 'codex', profileId: 'fixture' },
    { cli: 'claude', profileId: 'studio' },
    { cli: 'codex', profileId: 'secondary' }
  ]);
  assert.equal(scope.allowLocalPreviews, true);
  assert.deepEqual(selection.selected, [0, 1, 2]);
  assert.equal(selection.chains, undefined);
  assert.equal(scope.autoForAll, undefined);
  batch.tasks[2].reviewedProfile = 'studio';
  batch.providers!.push(
    { cli: 'agy', profileId: 'lab', label: 'Lab' },
    { cli: 'agy', profileId: 'design', label: 'Design' }
  );
  await mountReview(true);
  assert(await launch.isEnabled());
  const beforeAuto = handoffAnswers;
  await mode('Plan only');
  assert.equal(await fast.count(), 0);
  await mode(automatic);
  await fast.click();
  await access.getByText(automatic).waitFor();
  assert(await fast.isChecked());
  assert(await launch.isDisabled());
  await fast.click();
  await access.getByText(automatic).waitFor();
  assert(await launch.isEnabled());
  await fast.focus();
  await fast.press('Space');
  assert(await fast.isChecked());
  await access.getByText(automatic).waitFor();
  await page.getByRole('combobox', { name: 'Codex login for future teammates' }).click();
  await page.getByRole('option', { name: 'Default', exact: true }).click();
  assert(await launch.isDisabled());
  await page.getByRole('combobox', { name: /Antigravity login for future teammates/ }).click();
  await page.getByRole('option', { name: 'Lab', exact: true }).click();
  assert(await launch.isEnabled());
  assert(await picture.isChecked());
  const packages = page.getByRole('switch', { name: 'Package installs' });
  assert(await packages.isChecked());
  await packages.click();
  assert(!(await packages.isChecked()));
  await packages.click();
  assert.equal(handoffAnswers, beforeAuto);
  const fastRequest = page.waitForRequest((r) => r.url().endsWith('permits/handoff-demo'));
  await launch.click();
  const go = (await fastRequest).postDataJSON().selection;
  assert.deepEqual(go.shareFiles, [0, 1]);
  assert.deepEqual(go.taskProfiles, ['fixture', 'fixture', 'studio']);
  assert.equal(go.envelope.autoForAll, true);
  assert.equal(go.envelope.allowPackageInstalls, true);
  assert.deepEqual(go.envelope.workerLogins, { codex: 'fixture', agy: 'lab' });
  assert.equal(go.envelope.posture, 'auto_worktree');
  assert.deepEqual(
    go.envelope.approvedProviders.map((p: { profileId: string }) => p.profileId),
    ['fixture', 'studio', 'lab']
  );
  assert.equal(handoffAnswers, beforeAuto + 1);
  batch.providers!.splice(-2);
  const workerModels = [
    { id: 'small', label: 'Small', efforts: ['low', 'high'], defaultEffort: 'low' },
    { id: 'large', label: 'Large', efforts: ['medium', 'high'], defaultEffort: 'medium' },
    { id: 'fixed', label: 'Fixed', efforts: [], defaultEffort: '' }
  ];
  const editable = batch.tasks[2];
  editable.workerChoice = { model: 'small', effort: 'low' };
  editable.profileChoices = ['review', 'studio'].map((profileId) => ({
    profileId,
    model: 'small',
    effort: 'low'
  }));
  batch.workerProfiles = batch.providers!.map((p) => ({
    ...p,
    cli: p.cli === 'claude' ? 'claude' : 'codex',
    model: 'small',
    effort: 'low',
    models: workerModels
  }));
  batch.teamLogins = { codex: 'secondary' };
  batch.specialists!.push({
    id: 'guest-keyboard',
    label: 'Keyboard tester',
    specialty: 'Accessibility',
    instructions: '',
    icon: 'portrait:guest-4'
  });
  batch.tasks.push({ ...editable, title: 'Test keyboard navigation', agentId: 'guest-keyboard' });
  await mountReview(true);
  const control = (name: string) =>
    card.getByRole('combobox', { name: name + ' for Review accessibility', exact: true });
  const pickWorker = async (name: string, option: string) => {
    await control(name).click();
    await page.getByRole('option', { name: option, exact: true }).click();
  };
  assert.equal(await card.getByLabel(/^Provider for /).count(), 2);
  const brief = card.locator('summary').filter({ hasText: 'Test keyboard navigation' });
  const guestModel = card.getByRole('combobox', { name: 'Model for Test keyboard navigation' });
  const controlsBeforeHover = await guestModel.boundingBox();
  await brief.hover();
  assert.deepEqual(await guestModel.boundingBox(), controlsBeforeHover);
  await brief.press('Enter');
  assert(await brief.evaluate((el) => el.parentElement?.hasAttribute('open')));
  await brief.press('Enter');
  await pickWorker('Login', 'Work');
  await pickWorker('Model', 'Large');
  await pickWorker('Reasoning', 'High');
  await card
    .getByRole('combobox', { name: 'Login for Test keyboard navigation' })
    .getByText('Studio')
    .waitFor();
  await card
    .getByRole('combobox', { name: 'Model for Test keyboard navigation' })
    .getByText('Small')
    .waitFor();
  await pickWorker('Provider', 'Codex');
  await control('Login').getByText('Personal').waitFor();
  await pickWorker('Login', 'Default');
  await pickWorker('Model', 'Fixed');
  assert(await control('Reasoning').isDisabled());
  await control('Reasoning').getByText('Default', { exact: true }).waitFor();
  await pickWorker('Model', 'Large');
  await control('Reasoning').getByText('Medium').waitFor();
  await pickWorker('Reasoning', 'High');
  await card
    .getByRole('combobox', { name: 'Login for Test keyboard navigation' })
    .getByText('Studio')
    .waitFor();
  await page.setViewportSize({ width: 360, height: 1050 });
  assert(await card.evaluate((el) => el.scrollWidth <= el.clientWidth));
  if (process.env.UULI_TEAM_PREVIEW) {
    await page.setViewportSize({ width: 360, height: 1700 });
    await card.screenshot({
      animations: 'disabled',
      path: process.env.UULI_TEAM_PREVIEW + '-choices-narrow.png'
    });
    await page.setViewportSize({ width: 632, height: 1400 });
    await brief.hover();
    for (const theme of ['light', 'dark']) {
      await page.evaluate(
        (dark) => document.documentElement.classList.toggle('dark', dark),
        theme === 'dark'
      );
      await card.screenshot({
        animations: 'disabled',
        path:
          process.env.UULI_TEAM_PREVIEW + (theme === 'dark' ? '-choices-dark.png' : '-choices.png')
      });
    }
  }
  await page.setViewportSize({ width: 1024, height: 890 });
  assert(await picture.isChecked());
  await picture.uncheck();
  await priorFile.uncheck();
  await fast.click();
  assert(!(await picture.isChecked()));
  assert.equal(handoffAnswers, beforeAuto + 1);
  const changed = page.waitForRequest((r) => r.url().endsWith('permits/handoff-demo'));
  await launch.click();
  const result = (await changed).postDataJSON().selection;
  assert.deepEqual(result.shareFiles, []);
  assert.ok(reviewSelection(batch, result));
  assert.deepEqual(result.taskTargets, [
    null,
    null,
    { cli: 'codex', profileId: 'fixture', model: 'large', effort: 'high' },
    { cli: 'claude', profileId: 'studio', model: 'small', effort: 'low' }
  ]);
  assert.deepEqual(result.envelope.approvedProviders, [
    { cli: 'codex', profileId: 'fixture' },
    { cli: 'claude', profileId: 'studio' }
  ]);
  assert.equal(result.envelope.autoForAll, true);
  delete batch.references;
  batch.specialists!.pop();
  batch.tasks.pop();
  delete editable.workerChoice;
  delete batch.workerProfiles;
  delete batch.teamLogins;
  batch.tasks[2].reviewedProfile = 'review';

  await mountReview(true);
  await previews.click();
  await mode('Plan only');
  assert.equal(await previews.count(), 0);
  await mode(automatic);
  assert(!(await previews.isChecked()));
  await previews.click();
  await fast.click();
  assert(await fast.isChecked());
  await mode('Plan only');
  assert.equal(await fast.count(), 0);
  const planning = page.waitForRequest((r) => r.url().endsWith('permits/handoff-demo'));
  await launch.click();
  const readOnly = (await planning).postDataJSON().selection.envelope;
  assert.equal(readOnly.posture, 'plan');
  assert.equal(readOnly.autoForAll, undefined);
  assert.equal(readOnly.allowPackageInstalls, undefined);
  assert.equal(readOnly.allowLocalPreviews, false);
  assert.equal(readOnly.softBudget, undefined);

  batch.previousEnvelope = {
    ...batch.envelope!,
    posture: 'plan',
    approvedProviders: [{ cli: 'claude', profileId: 'review' }],
    allowLocalPreviews: false
  };
  await mountReview(true);
  assert.equal(await card.getByText('Needs profile approval', { exact: true }).count(), 2);
  assert.equal(await card.getByText(/Profile already approved/).count(), 1);
  assert(await page.getByText(/New · Auto in isolated copies/).isVisible());
  if (process.env.UULI_TEAM_PREVIEW)
    await card.screenshot({
      animations: 'disabled',
      path: process.env.UULI_TEAM_PREVIEW + '-expand.png'
    });
  await page.getByText('Compare with current access').click();
  assert(await page.getByText(/Local previews off/).isVisible());
  assert(await page.getByRole('button', { name: 'Approve changes' }).isEnabled());
  const cancel = page.waitForRequest((r) => r.url().endsWith('permits/handoff-demo'));
  await page.getByRole('button', { name: 'Not now' }).click();
  assert.equal((await cancel).postDataJSON().allow, false);
  // An update may replace a disconnected profile. It must not remain required.
  const originalBatch = { ...batch };
  batch.previousEnvelope = {
    ...batch.envelope!,
    approvedProviders: [{ cli: 'claude', profileId: 'review' }]
  };
  batch.envelope = {
    ...batch.envelope!,
    approvedProviders: [{ cli: 'codex', profileId: 'fixture' }]
  };
  batch.providers = batch.providers!.filter((p) => p.cli !== 'claude');
  batch.tasks = [];
  batch.title = 'Switch the team to a connected profile';
  await mountReview(true);
  assert.match(
    (await card.innerText()).replace(/\s+/g, ' '),
    /The previous Claude profile is unavailable/
  );
  assert(await page.getByRole('heading', { name: 'Providers & limits' }).isVisible());
  assert.equal(await page.getByText('Required', { exact: true }).count(), 1);
  assert.match(
    await page.getByText('Required', { exact: true }).locator('..').innerText(),
    /Codex/
  );
  assert.equal(await page.getByRole('switch', { name: /Claude/ }).count(), 0);
  if (process.env.UULI_TEAM_PREVIEW) {
    for (const theme of ['light', 'dark']) {
      await page.evaluate(
        (t) => document.documentElement.classList.toggle('dark', t === 'dark'),
        theme
      );
      await card.screenshot({
        animations: 'disabled',
        path: process.env.UULI_TEAM_PREVIEW + '-provider-card-' + theme + '.png'
      });
    }
  }
  const update = page.waitForRequest((r) => r.url().endsWith('permits/handoff-demo'));
  await page.getByRole('button', { name: 'Approve changes' }).click();
  assert.deepEqual((await update).postDataJSON().selection.envelope.approvedProviders, [
    { cli: 'codex', profileId: 'fixture' }
  ]);
  Object.assign(batch, originalBatch);
  delete batch.previousEnvelope;
  batch.envelope = {
    ...batch.envelope!,
    posture: 'plan',
    project: undefined,
    allowLocalPreviews: false
  };
  await mountReview(true);
  assert(await page.getByText('Plan only').isVisible());
  assert.equal(await access.count(), 0);
  assert.equal(await previews.count(), 0);
  batch.offerProject = true;
  batch.projectName = 'Web calculator';
  batch.sourceLine = 'source';
  batch.project = undefined;
  batch.developer = undefined;
  await mountReview(true, 'saved', true);
  assert(await page.getByText(/You can still plan without files/).isVisible());
  assert(await launch.isEnabled());
  await page.route(origin + 'api/projects', (r) =>
    r.fulfill({
      json: {
        chats: [],
        defaults: {},
        projects: [{ id: 'apple', name: 'Orchard', code: true, path: '~/Garden/orchard' }]
      }
    })
  );
  await page.route(origin + 'api/projects?review=apple', (r) =>
    r.fulfill({ json: { base: 'main' } })
  );
  await page.route(origin + 'api/chats/demo/creations', (r) =>
    r.fulfill({
      json: {
        versions: [{ id: 'initial', name: 'Web calculator.html', version: 1, current: true }]
      }
    })
  );
  await mountReview(true);
  const draft = page.getByRole('combobox', { name: 'Start with' });
  await draft.waitFor();
  assert.match(await draft.innerText(), /Web calculator/);
  await access.click();
  assert.equal(await page.getByRole('option', { name: automatic }).count(), 0);
  await page.keyboard.press('Escape');
  if (process.env.UULI_TEAM_PREVIEW)
    await card.screenshot({
      animations: 'disabled',
      path: process.env.UULI_TEAM_PREVIEW + '-create.png'
    });
  const create = page.waitForRequest((r) => r.url().endsWith('permits/handoff-demo'));
  await launch.click();
  const fresh = (await create).postDataJSON();
  assert.deepEqual(fresh.project, { name: 'Web calculator', draft: 'initial' });
  assert.deepEqual(fresh.selection.envelope.project, {
    path: '~/Uuli/Projects/web-calculator',
    baseBranch: 'main'
  });
  assert.equal(fresh.selection.envelope.posture, 'ask');
  await mountReview(true);
  const projectName = page.getByRole('textbox', { name: 'Project name' });
  await projectName.fill('   ');
  assert(await launch.isDisabled());
  await page.getByRole('button', { name: 'Plan without files' }).click();
  assert(await page.getByText('Plan only').isVisible());
  assert(await launch.isEnabled());
  await page.getByRole('button', { name: 'Use existing project' }).click();
  await page.getByRole('button', { name: /Orchard/ }).click();
  await page.getByText('origin/main', { exact: true }).waitFor();
  assert.equal(await draft.count(), 0);
  const reuse = page.waitForRequest((r) => r.url().endsWith('permits/handoff-demo'));
  await launch.click();
  const linked = (await reuse).postDataJSON();
  assert.deepEqual(linked.project, { id: 'apple', base: 'main' });
  assert.deepEqual(linked.selection.envelope.project, {
    path: '~/Garden/orchard',
    baseBranch: 'origin/main'
  });
  await page.unroute(origin + 'api/projects');
  await page.unroute(origin + 'api/projects?review=apple');
  await page.unroute(origin + 'api/chats/demo/creations');
  await page.goto(origin);
  let previewTask = '';
  let previewState: 'idle' | 'starting' | 'ready' | 'linked' | 'unverified' = 'idle';
  let failLaunch = false;
  const previewActions: string[] = [];
  await page.route('**/api/chats/demo/results*', async (route) => {
    if (route.request().method() === 'POST') {
      const data = route.request().postDataJSON();
      if (data.action === 'preview') previewTask = data.task;
      if (['stop', 'restart'].includes(data.action)) assert.equal(data.control, 'lease');
      previewActions.push(data.action);
      let status = 'ready';
      if (data.action === 'help') status = 'waiting';
      else if (data.action === 'stop') {
        previewState = 'idle';
        status = 'stopped';
      } else if (data.action === 'restart') {
        previewState = 'ready';
      } else if (failLaunch) status = 'failed';
      else {
        previewState = 'starting';
        status = 'busy';
      }
      return route.fulfill({ json: { status } });
    }
    if (new URL(route.request().url()).searchParams.get('line') === 'setup')
      return route.fulfill({
        json: [
          { run: 'setup', task: 'check', child: 'checker', files: [], checks: [], blockers: 0 }
        ]
      });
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
            needsSetup: previewState === 'unverified',
            ...(previewState === 'starting' ? { starting: true } : {}),
            ...(previewState === 'ready'
              ? { control: 'lease', preview: 'http://127.0.0.1:4444/' }
              : {}),
            ...(previewState === 'linked' ? { preview: 'http://127.0.0.1:5555/' } : {}),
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
  if (process.env.UULI_TEAM_PREVIEW) {
    await page.setViewportSize({ width: 1024, height: 1110 });
    const cardsCss = output.find((c) => c.fileName.endsWith('.css'));
    assert(cardsCss?.type === 'asset');
    await page.addStyleTag({ content: String(cardsCss.source) });
    await page.evaluate(async () => {
      const url = '/fixture.js';
      const { mount, Question, Usage } = await import(url);
      document.body.style.cssText =
        'max-width:760px;margin:auto;padding:20px;display:grid;gap:16px';
      const worker = { name: 'Byte', id: 'builtin-builder', icon: 'portrait:builder' };
      mount(Question, {
        target: document.body,
        props: {
          ask: {
            id: 'demo-q',
            local: { workflowInput: { worker, workerName: 'Byte', stageName: 'Keyboard controls' } }
          },
          questions: [
            {
              id: 'input',
              question: 'Should Escape clear the full expression?',
              detail: 'This changes how keyboard shortcuts work.',
              choices: [
                {
                  label: 'Clear the expression',
                  description: 'Start over from zero.',
                  recommended: true
                },
                { label: 'Clear the last entry', description: 'Keep the earlier numbers.' }
              ]
            }
          ]
        }
      });
      mount(Usage, {
        target: document.body,
        props: {
          usage: {
            'By Workflow': [
              {
                key: 'garden',
                name: 'Build a web calculator',
                tokens: 180000,
                input: 170000,
                output: 10000,
                cacheRead: 96000,
                cacheWrite: 5000,
                duration: 780000,
                rework: 27000,
                reworkMs: 86000,
                runs: 1,
                tasks: 4,
                taskTokens: 180000,
                models: ['Opus', 'Codex'],
                top: 'Build'
              }
            ]
          }
        }
      });
    });
    await page.getByText('Build a web calculator', { exact: true }).click();
    for (const dark of [false, true]) {
      await page.evaluate((d) => document.documentElement.classList.toggle('dark', d), dark);
      await page.screenshot({
        path: process.env.UULI_TEAM_PREVIEW + '-cards-' + (dark ? 'dark' : 'light') + '.png',
        fullPage: true,
        animations: 'disabled'
      });
    }
    await page.setViewportSize({ width: 1024, height: 890 });
  }
  const previewButton = page.getByRole('button', { name: 'Preview app', exact: true });
  const browserLink = page.getByRole('link', { name: 'Open in browser' });
  const previewCount = () => page.locator('body').getAttribute('data-opened');
  const resultCard = page.getByRole('region', { name: 'Garden', exact: true });
  const resultsReview = resultCard.locator('details').first();
  await resultsReview.locator('summary').click();
  const nextResult = () =>
    page.waitForResponse(
      (r) => r.request().method() === 'GET' && r.url().includes('/demo/results')
    );
  const waiting = nextResult();
  await previewButton.click();
  await waiting;
  await page.getByText('Starting preview…').waitFor();
  assert.equal(await resultCard.getByRole('button', { name: 'Cancel' }).count(), 0);
  previewState = 'ready';
  assert.equal(await browserLink.getAttribute('href'), 'http://127.0.0.1:4444/');
  assert.equal(await browserLink.getAttribute('target'), '_blank');
  assert(await browserLink.evaluate((el) => el.hasAttribute('data-uuli-browser')));
  assert.equal(await previewCount(), '1');
  assert.deepEqual(JSON.parse((await page.locator('body').getAttribute('data-preview'))!), {
    name: 'Garden',
    url: 'http://127.0.0.1:4444/',
    parent: 'demo',
    line: 'summary',
    task: 'integrated'
  });
  assert(await resultsReview.evaluate((el) => el.hasAttribute('open')));
  await resultsReview.locator('summary').click();
  if (process.env.UULI_TEAM_PREVIEW) {
    for (const dark of [false, true]) {
      await page.evaluate((d) => document.documentElement.classList.toggle('dark', d), dark);
      await resultCard.screenshot({
        animations: 'disabled',
        path: process.env.UULI_TEAM_PREVIEW + '-running-' + (dark ? 'dark' : 'light') + '.png'
      });
    }
    await page.setViewportSize({ width: 380, height: 890 });
    await resultCard.screenshot({
      animations: 'disabled',
      path: process.env.UULI_TEAM_PREVIEW + '-running-narrow.png'
    });
    assert(await resultCard.evaluate((el) => el.scrollWidth <= el.clientWidth));
    await page.setViewportSize({ width: 1024, height: 890 });
  }
  await previewButton.click();
  assert.equal(await previewCount(), '2');
  assert.equal(await page.locator('body').getAttribute('data-tabs'), '1');
  assert.deepEqual(previewActions, ['preview']);
  await page.getByRole('button', { name: 'Restart', exact: true }).click();
  await browserLink.waitFor();
  assert.equal(await previewCount(), '3');
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  failLaunch = true;
  await previewButton.click();
  await page.getByRole('button', { name: 'Ask Uuli for help' }).click();
  await page.getByText(/Review “Troubleshoot app preview”/).waitFor();
  assert.deepEqual(previewActions, ['preview', 'restart', 'stop', 'preview', 'help']);
  assert.equal(previewTask, 'integrated');
  assert.equal(await page.locator('iframe').count(), 0);
  assert.equal(
    await page.getByRole('button', { name: /Source files/ }).getAttribute('aria-expanded'),
    'false'
  );

  previewState = 'unverified';
  await resultCard.getByRole('button', { name: 'Refresh files' }).click();
  await resultCard.getByRole('button', { name: 'Set up preview' }).waitFor();
  assert.equal(await previewButton.count(), 0);
  await resultCard.getByRole('button', { name: 'Set up preview' }).click();
  await resultCard.getByText(/Review “Troubleshoot app preview”/).waitFor();
  assert.equal(previewActions.at(-1), 'help');
  // A verified worker's live server has no local controls, but still refreshes on exit.
  previewState = 'linked';
  const setupResult = page.waitForResponse((response) =>
    response.url().includes('results?line=setup')
  );
  await page.evaluate(async () => {
    const url = '/fixture.js';
    const { mount, Results } = await import(url);
    mount(Results, {
      target: document.body,
      props: {
        parent: 'demo',
        line: 'setup',
        folder: 'fixture',
        runs: [{ id: 'setup', title: 'Troubleshoot app preview', status: 'Completed' }],
        live: []
      }
    });
  });
  await page.getByRole('link', { name: /Troubleshoot app preview/ }).scrollIntoViewIfNeeded();
  await setupResult;
  await resultCard.getByText('Running locally').waitFor({ timeout: 10000 });
  assert.equal(await previewButton.count(), 1);
  assert.equal(await page.getByRole('region', { name: 'Troubleshoot app preview' }).count(), 0);
  assert.equal(await browserLink.getAttribute('href'), 'http://127.0.0.1:5555/');
  assert.equal(await resultCard.getByRole('button', { name: 'Restart' }).count(), 0);
  assert.equal(await previewCount(), '3');
  previewState = 'idle';
  await browserLink.waitFor({ state: 'hidden', timeout: 10000 });
  // A delayed start must not take focus back from a different workbench tool.
  failLaunch = false;
  const pendingPreview = nextResult();
  await previewButton.click();
  await pendingPreview;
  await page.evaluate(() => window.dispatchEvent(new Event('switchtool')));
  previewState = 'ready';
  await browserLink.waitFor();
  assert.equal(await previewCount(), '3');
  assert.deepEqual(previewActions, [
    'preview',
    'restart',
    'stop',
    'preview',
    'help',
    'help',
    'preview'
  ]);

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
  await page.getByRole('dialog', { name: 'Guest routing' }).getByLabel('Remove Leo').click();
  assert.doesNotMatch(await page.title(), /@Leo/);
  assert.match(await page.title(), /@Byte/);
  await page.getByText('package.json', { exact: true }).waitFor();
  const approval = page.getByLabel(/Allow these exact changes/);
  assert(!(await approval.isChecked()));
  await approval.check();
  await page.setViewportSize({ width: 1024, height: 890 });

  // Set up a project, grant Developer Mode, then adjust worker limits in the same form.
  const grant = { scope: 'folder', identity: 'a'.repeat(64), connections: [] };
  const writes: Array<{
    teamLogins?: Record<string, string>;
    teamModels?: Record<string, { model: string; effort: string }>;
    developer?: unknown;
    maxConcurrentWorkers?: number;
    project?: string;
    isolated?: boolean;
  }> = [];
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
        return route.fulfill({
          json: {
            profiles: [
              profile,
              { ...profile, cli: 'claude', id: 'studio', label: 'Studio', models: workerModels },
              { ...profile, cli: 'claude', id: 'office', label: 'Office' }
            ],
            primary: profile.id
          }
        });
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
  const folderPath = page.getByRole('textbox', { name: 'Project folder', exact: true });
  const sessions = page.getByRole('combobox', { name: 'Work sessions' });
  const createReview = page.getByRole('alertdialog', { name: 'Create this project?' });
  await button('New project').click();
  await createReview.getByText('~/Uuli/Projects/team-demo').waitFor();
  await createReview.getByRole('button', { name: 'Cancel' }).click();
  await createReview.waitFor({ state: 'hidden' });
  assert.equal(await folderPath.inputValue(), '');
  assert(await button('Save settings').isDisabled());
  assert.equal(ready, false);
  assert.equal(writes.length, 0);

  // A pending edit to the checkout mode must survive dismissing the suggestion.
  await sessions.click();
  await page.getByRole('option', { name: 'Direct checkout' }).click();
  await button('New project').click();
  await createReview.waitFor();
  await page.keyboard.press('Escape');
  await createReview.waitFor({ state: 'hidden' });
  assert.equal(await folderPath.inputValue(), '');
  assert.match(await sessions.innerText(), /Direct checkout/);
  assert(await button('Save settings').isEnabled());
  assert.equal(ready, false);
  assert.equal(writes.length, 0);

  await button('New project').click();
  await button('Create and save').click();
  await button('Check project setup').waitFor();
  assert.equal(writes[0].project, '~/Uuli/Projects/team-demo');
  assert.equal(writes[0].isolated, true);
  assert.equal(await folderPath.inputValue(), writes[0].project);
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
  await page.getByRole('combobox', { name: 'Claude team login' }).click();
  await page.getByRole('option', { name: 'Studio', exact: true }).click();
  await page.getByRole('combobox', { name: 'Claude team model' }).click();
  await page.getByRole('option', { name: 'Large', exact: true }).click();
  await page.getByRole('combobox', { name: 'Claude team reasoning' }).click();
  await page.getByRole('option', { name: 'High', exact: true }).click();
  await page.getByText('Workflow and agent notes for this folder').click();
  await page.getByLabel('Concurrent workers').fill('2');
  await button('Save settings').click();
  await page.waitForFunction(() => document.title === 'Closed');
  assert.equal(writes.length, 3);
  assert.deepEqual(writes[2].developer, grant);
  assert.equal(writes[2].maxConcurrentWorkers, 2);
  assert.deepEqual(writes[2].teamLogins, { claude: 'studio' });
  assert.deepEqual(writes[2].teamModels, { claude: { model: 'large', effort: 'high' } });
  // Starting with Developer Mode still requires two distinct confirmations.
  const actions: string[] = [];
  let staleSetup = false;
  const project = '~/Uuli/Projects/team-demo';
  await page.route(origin + 'api/chats/folders/first*', async (route) => {
    const req = route.request();
    if (req.method() === 'GET')
      return route.fulfill({
        json: staleSetup
          ? null
          : actions.length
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
      if (data.name === 'Changed') {
        staleSetup = true;
        return route.fulfill({ status: 409, json: {} });
      }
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
  await review.getByLabel('Project name').fill('Changed');
  await review.getByRole('button', { name: 'Create project' }).click();
  await page.getByRole('alert').filter({ hasText: 'Folder settings' }).waitFor();
  await button('Just chat').click();
  await page.waitForFunction(() => document.title === 'Done');
  assert.deepEqual(actions, []);
  staleSetup = false;
  await quick();
  await enable.click();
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
  const teamHistory: { id: string; task: string; text: string; at: string }[] = [];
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
  let outage = 0;
  let skew = false;
  await page.route(origin + 'api/agents?details=task', (r) =>
    outage
      ? r.fulfill({ status: outage })
      : r.fulfill({
          json: {
            version: skew ? version + 1 : version,
            stages: liveStages().map((s, i) =>
              i
                ? s
                : {
                    ...s,
                    envelope: {
                      posture: version === 1 ? 'auto_worktree' : 'plan',
                      allowLocalPreviews: true,
                      project: true,
                      canElevate: true,
                      maxConcurrency: 3
                    }
                  }
            ),
            teamPosts,
            teamHistory,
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
  await page.getByRole('combobox', { name: /Team access.*Auto/ }).click();
  const change = page.waitForRequest(
    (r) => r.url() === origin + 'api/agents' && r.method() === 'POST'
  );
  await page.getByRole('option', { name: 'Plan', exact: true }).click();
  assert.equal(await page.getByRole('button', { name: 'Change access' }).count(), 0);
  const accessChange = (await change).postDataJSON();
  assert.equal(accessChange.action, 'set_mode');
  assert.equal(accessChange.runId, 'b&c');
  assert.equal(accessChange.version, version);
  assert.equal(accessChange.mode, 'plan');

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
  teamHistory.push({
    id: 'worker-post',
    task: 'task',
    text: 'Thinking it over',
    at: new Date().toISOString()
  });
  await simulate('Running checks', 'Thinking it over');
  const posted = team.getByRole('article').filter({ hasText: 'Thinking it over' });
  await posted.getByText('Thinking it over', { exact: true }).waitFor();
  assert.equal(await posted.getByRole('status').count(), 0);
  await activity.getByText('Running checks').waitFor();
  assert.equal(await workerStatus.count(), 1);
  assert.equal(await team.getByText('Not posted').count(), 0);
  await simulate('Thinking it over');
  await workerStatus.waitFor();
  assert.equal(await posted.count(), 1);
  await paths.getByRole('button', { name: /Step details · 3b/ }).click();
  const chatLink = paths.getByRole('link', { name: /Open chat · 3b/ });
  await chatLink.hover();
  await page.waitForFunction(() => {
    const link = document.querySelector('a[aria-label^="Open chat · 3b"]');
    return (
      link &&
      getComputedStyle(link).backgroundColor === 'rgba(0, 0, 0, 0)' &&
      getComputedStyle(link.parentElement!).backgroundColor !== 'rgba(0, 0, 0, 0)'
    );
  });
  if (process.env.UULI_TEAM_PREVIEW)
    await paths.screenshot({ path: process.env.UULI_TEAM_PREVIEW + '-hover.png' });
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
  const toolbar = team.getByRole('group', { name: 'Text actions' });
  const passage = note.locator('code');
  await composer.fill('Draft');
  await passage.scrollIntoViewIfNeeded();
  await passage.selectText();
  await toolbar.getByRole('button', { name: 'Quote' }).click();
  assert.equal(await composer.inputValue(), 'Draft\n\n> engine.mjs\n\n');
  await passage.selectText();
  await toolbar.getByRole('button', { name: 'Edit' }).click();
  await team.getByRole('textbox', { name: 'Edited text' }).fill('Edited');
  await team.getByRole('button', { name: 'Add to chat' }).click();
  assert.equal(await composer.inputValue(), 'Draft\n\n> engine.mjs\n\n> Edited\n\n');
  assert.equal(messages.length, 0);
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
  // A details poll can beat the list, race a server update or lose the connection.
  // Check node identity so even a brief unmount between polls fails the test.
  const originalPost = await note.elementHandle();
  const detailsRead = () =>
    page.waitForResponse((r) => r.url() === origin + 'api/agents?details=task');
  skew = true;
  await detailsRead();
  outage = 409;
  await detailsRead();
  outage = 503;
  await team.getByText('Reconnecting…').waitFor();
  assert.ok(await originalPost.evaluate((el) => el.isConnected));
  assert.equal(await page.getByText(/Couldn.t load this team/).count(), 0);
  outage = 0;
  skew = false;
  version = 2;
  await paths.getByRole('button', { name: /Check accessibility.*Art/ }).waitFor({ timeout: 12000 });
  await team.getByText(/Art joined/).waitFor();
  assert.ok(await originalPost.evaluate((el) => el.isConnected));
  assert.equal(await team.getByText('Reconnecting…').count(), 0);
  await page.getByRole('combobox', { name: /Team access.*Plan/ }).click();
  await page.getByRole('option', { name: 'Auto in worktree', exact: true }).click();
  const accessRequest = page.waitForRequest(
    (r) => r.url() === origin + 'api/agents' && r.method() === 'POST'
  );
  await page.getByRole('button', { name: 'Change access' }).click();
  const upgraded = (await accessRequest).postDataJSON();
  assert.equal(upgraded.mode, 'auto');
  assert.equal(upgraded.version, version);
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
  await team.getByText('Coordinating', { exact: true }).waitFor();
  const parentLink = page.getByRole('link', { name: /Open parent chat · Uuli ·/ });
  await parentLink.locator('.activity-spinner').waitFor();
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
  await team
    .getByText('Coordinating', { exact: true })
    .waitFor({ state: 'hidden', timeout: 12000 });
  assert.equal(await parentLink.locator('.activity-spinner').count(), 0);
  assert.equal(await parentLink.evaluate((el) => el.getAnimations().length), 0);
  const reply =
    'Correct. **2 + 3 × 4 = 14.**\n\nI asked @Byte (3b) to verify the shortcut and cover it in the acceptance suite. Use `@Byte (3b)` in chat.';
  teamPosts.push({ id: 'parent-answer', role: 'uuli', text: reply, at: new Date().toISOString() });
  const answer = team.getByRole('article').filter({ hasText: 'cover it in the acceptance suite.' });
  await answer.getByRole('heading', { name: 'Uuli' }).waitFor({ timeout: 12000 });
  assert.equal(await answer.locator('strong').innerText(), '2 + 3 × 4 = 14.');
  assert.equal(await answer.locator('code').innerText(), '@Byte (3b)');
  assert.equal(await answer.locator('code a').count(), 0);
  assert.equal(await sentPost.count(), 1);
  assert.equal(await team.getByText('Coordinating', { exact: true }).count(), 0);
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
  outage = 403;
  await originalPost.waitForElementState('hidden');
  // The recovery banner belongs to all team tabs, including Map and Diff.
  await page
    .getByRole('alert')
    .filter({ hasText: /Couldn.t load this team/ })
    .getByRole('button', { name: 'Reload' })
    .waitFor();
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
  const decisions: {
    decision: string;
    integration?: unknown;
    renewAccess?: boolean;
    content?: string;
    switchTo?: unknown;
  }[] = [];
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
  const stopped = page.waitForResponse(origin + 'api/agents');
  await page.getByRole('button', { name: 'Stop run', exact: true }).click();
  await stopped;
  assert.deepEqual(decisions.at(-1), { action: 'stop_run', id: paused.id });
  // A restart expires permission, not the saved mode or the worker's question.
  // No other decision, or merely opening and dismissing the drawer, can renew access.
  assert(decisions.every((d) => d.renewAccess === undefined));
  await page.route(origin + 'api/agents?details=start-0', (r) =>
    r.fulfill({
      json: {
        version: 3,
        stages: shared.map((s, i) =>
          i
            ? s
            : {
                ...s,
                envelope: {
                  posture: 'auto_worktree',
                  project: true,
                  allowLocalPreviews: true,
                  maxConcurrency: 3,
                  softBudget: { maxWorkers: 12, maxMinutes: 90 }
                }
              }
        ),
        profiles: [],
        events: [],
        renewal: {
          project: 'Team Demo',
          base: 'main@ee591cffbc',
          profiles: ['Claude · Work', 'Codex · Default']
        },
        steps: recoveryTasks.map((task, i) => ({
          stage: task,
          task,
          child: 'worker-' + i,
          agent: 'builtin-builder',
          status: paused.status,
          attempt: 1
        }))
      }
    })
  );
  for (const state of ['interrupted', 'paused_quota', 'needs_user']) {
    paused.runstate = state;
    paused.status = state === 'needs_user' ? 'waiting_user' : state;
    await showTeam();
    const reviewAccess = team.getByRole('button', { name: 'Review team access' });
    const before: number = decisions.length;
    await reviewAccess.click();
    await resumeDialog.getByRole('heading', { name: 'Renew team access' }).waitFor();
    await resumeDialog.getByText('Auto in worktree').waitFor();
    await resumeDialog.getByText('Team Demo', { exact: true }).waitFor();
    await resumeDialog.getByText('3 at once · 12 total · 90 min').waitFor();
    await resumeDialog.getByText('Codex · Default').waitFor();
    await resumeDialog.getByText('On · Only on this computer').waitFor();
    if (state === 'interrupted') {
      await resumeDialog.getByText(/All 7 interrupted steps/).waitFor();
      if (process.env.UULI_TEAM_PREVIEW) {
        for (const theme of ['dark', 'light']) {
          await page.evaluate(
            (t) => document.documentElement.classList.toggle('dark', t === 'dark'),
            theme
          );
          await resumeDialog.screenshot({
            path: process.env.UULI_TEAM_PREVIEW + '-renewal-' + theme + '.png',
            animations: 'disabled'
          });
        }
      }
    } else if (state === 'needs_user') {
      await resumeDialog.getByText(/answer the waiting question separately/).waitFor();
    }
    await resumeDialog.getByRole('button', { name: 'Keep paused' }).click();
    await resumeDialog.waitFor({ state: 'detached' });
    assert.equal(decisions.length, before);
    await reviewAccess.click();
    const approved = page.waitForResponse(origin + 'api/agents');
    await resumeDialog
      .getByRole('button', {
        name:
          state === 'needs_user'
            ? 'Renew access'
            : state === 'paused_quota'
              ? 'Renew & retry'
              : 'Renew & resume'
      })
      .click();
    await approved;
    await resumeDialog.waitFor({ state: 'detached' });
    assert.equal(decisions.length, before + 1);
    const decision = decisions.at(-1)!;
    assert.equal(decision.decision, 'resume');
    assert.equal(decision.renewAccess, true);
    assert.equal(decision.content, '');
    assert.deepEqual(
      decision.switchTo,
      state === 'paused_quota' ? { task: paused.task } : undefined
    );
  }
  // A sign-in problem belongs to a step. The parent and the team chat stay available.
  await page.setViewportSize({ width: 1250, height: 800 });
  const failedWorker = {
    ...paused,
    title: 'Plan a web calculator',
    stage: 'Define the first release',
    status: 'failed',
    runstate: 'running',
    idx: 0,
    chain: ['Define the first release'],
    child: 'worker-pm',
    agent: 'builtin-pm',
    cli: 'claude',
    task: 'worker-pm'
  };
  const failedAttempt = {
    task: failedWorker.task,
    agent: failedWorker.agent,
    child: failedWorker.child,
    stage: 'pm',
    status: 'failed',
    attempt: 1,
    errorCode: 'provider_unavailable',
    summary:
      'Claude couldn’t sign in. Reconnect it in Settings under AI providers, or use another AI for this work.',
    finished: new Date().toISOString()
  };
  const failedDetails = {
    version: failedWorker.version,
    stages: [
      {
        id: 'pm',
        agentId: failedWorker.agent,
        name: failedWorker.stage,
        goal: 'Define the first release and acceptance examples.',
        dependsOn: [],
        envelope: { posture: 'plan', maxConcurrency: 3, allowLocalPreviews: false }
      }
    ],
    profiles: [],
    events: [],
    steps: [failedAttempt]
  };
  await page.route(origin + 'api/agents?folder=*', (r) => r.fulfill({ json: [failedWorker] }));
  await page.route(origin + 'api/agents?details=worker-pm', (r) =>
    r.fulfill({ json: failedDetails })
  );
  const retryDraft = team.getByRole('button', { name: 'Draft a retry with another AI' });
  const retryField = team.getByRole('textbox', { name: 'Message the team' });
  const initialMessages = messages.length;
  const initialDecisions = decisions.length;
  await showTeam();
  await team.getByText('Step failed', { exact: true }).waitFor();
  await page.locator('header').getByText('Needs attention', { exact: true }).waitFor();
  assert.equal(
    await team.getByRole('link', { name: 'Check sign-in' }).getAttribute('href'),
    '/settings#primary'
  );
  if (process.env.UULI_TEAM_PREVIEW) {
    for (const theme of ['dark', 'light']) {
      await page.evaluate(
        (t) => document.documentElement.classList.toggle('dark', t === 'dark'),
        theme
      );
      await page.screenshot({
        path: process.env.UULI_TEAM_PREVIEW + '-provider-' + theme + '.png',
        animations: 'disabled'
      });
    }
  }
  await page.setViewportSize({ width: 360, height: 730 });
  assert(await team.evaluate((el) => el.scrollWidth <= el.clientWidth));
  if (process.env.UULI_TEAM_PREVIEW)
    await page.screenshot({
      path: process.env.UULI_TEAM_PREVIEW + '-provider-narrow.png',
      animations: 'disabled'
    });
  await retryField.fill('Keep the brief.');
  await retryDraft.click();
  const edited = await retryField.inputValue();
  assert.match(edited, /^Keep the brief\.\s+Please retry step 1 with another connected AI profile/);
  assert(await retryField.evaluate((el) => document.activeElement === el));
  await retryDraft.click();
  assert.equal(await retryField.inputValue(), edited);
  assert.equal(messages.length, initialMessages);
  assert.equal(decisions.length, initialDecisions);
  await page.setViewportSize({ width: 1250, height: 800 });
  failedWorker.runstate = 'failed';
  await showTeam();
  await team.getByText('Step failed', { exact: true }).waitFor();
  await page.locator('header').getByText('Failed', { exact: true }).waitFor();
  assert.equal(await retryDraft.count(), 0);
  failedWorker.runstate = 'running';
  failedAttempt.errorCode = 'provider_failed';
  await showTeam();
  await team.getByText('Step failed', { exact: true }).waitFor();
  assert.equal(await retryDraft.count(), 0);
  assert.equal(await team.getByRole('link', { name: 'Check sign-in' }).count(), 0);

  // A large expansion should reveal the active worker in either layout.
  await page.setViewportSize({ width: 356, height: 720 });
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
  const nodes = workMap.locator('button[data-node][aria-pressed]');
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
  assert.equal(await nodes.count(), 45);
  const fit = workMap.getByRole('button', { name: 'Fit map to window' });
  const canvas = workMap.locator('.canvas');
  const center = await canvas.boundingBox();
  assert(center);
  const offset = () => canvas.evaluate((el) => [el.scrollLeft, el.scrollTop]);
  const startOffset = await offset();
  const mx = center.x + center.width / 2,
    my = center.y + center.height / 2;
  await page.mouse.move(mx, my);
  await page.mouse.down();
  await page.mouse.move(mx + 70, my - 55, { steps: 8 });
  await page.mouse.up();
  const shifted = await offset();
  assert(
    shifted[0] < startOffset[0] - 55 && shifted[1] > startOffset[1] + 45,
    JSON.stringify({ startOffset, shifted })
  );
  assert.equal(await fit.getAttribute('aria-pressed'), 'false');
  async function wheelZoom(x: number, y: number) {
    const board = canvas.locator('.board');
    const before = await board.boundingBox();
    assert(before);
    await page.mouse.move(x, y);
    await page.mouse.wheel(0, -120);
    await page.waitForFunction(
      (width) =>
        document.querySelector('.canvas .board')!.getBoundingClientRect().width > width + 1,
      before.width
    );
    const after = await board.boundingBox();
    assert(after);
    const gain = after.width / before.width;
    assert(Math.abs((x - before.x) * gain + after.x - x) < 2);
    assert(Math.abs((y - before.y) * gain + after.y - y) < 2);
    await page.mouse.wheel(0, 120);
    await page.waitForFunction(
      (width) =>
        Math.abs(document.querySelector('.canvas .board')!.getBoundingClientRect().width - width) <
        1,
      before.width
    );
  }
  await wheelZoom(mx + 70, my - 55);
  await fit.click();
  assert.deepEqual(await offset(), startOffset);
  await workMap.getByRole('button', { name: 'Zoom in' }).click();
  assert.equal(await fit.getAttribute('aria-pressed'), 'false');
  await workMap.getByRole('button', { name: 'Zoom out' }).click();
  await fit.click();
  assert.equal(await fit.getAttribute('aria-pressed'), 'true');
  assert(
    await nodes.evaluateAll((items) =>
      items.every((el) => {
        const bounds = el.closest('[aria-label="Team work map"]')!.getBoundingClientRect();
        const r = el.getBoundingClientRect();
        return (
          r.left >= bounds.left &&
          r.right <= bounds.right &&
          r.top >= bounds.top &&
          r.bottom <= bounds.bottom
        );
      })
    )
  );
  await mapShot('fit');
  await workMap.getByRole('button', { name: 'Browse' }).click();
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

  // Two sequential assignments can be done while a named parent is still working.
  const lead = { id: 'builtin-architect', name: 'Leo', icon: 'portrait:architect' };
  const handoffStages = [
    {
      id: 'plan',
      agentId: 'builtin-pm',
      name: 'Define the release',
      dependsOn: [],
      envelope: { posture: 'plan', maxConcurrency: 3 }
    },
    {
      id: 'design',
      agentId: 'guest-design',
      name: 'Design the theme picker',
      dependsOn: [],
      standIn: { ...added.standIn, icon: 'portrait:guest-24' }
    }
  ];
  const stamp = (n: number) => new Date(Date.now() - n * 60000).toISOString();
  await page.route(origin + 'api/agents?folder=*', (r) =>
    r.fulfill({
      json: [
        {
          id: 'b&c',
          version: 3,
          task: 'design-step',
          parent: 'demo',
          parentState: 'coordinating',
          parentAgent: lead,
          managed: true,
          paths: true,
          title: 'Build the theme picker',
          stage: handoffStages[1].name,
          status: 'completed',
          runstate: 'running',
          child: 'designer',
          started: stamp(6),
          agent: 'guest-design',
          chain: handoffStages.map((s) => s.name),
          idx: 1,
          tokens: '4500',
          cli: 'codex'
        }
      ]
    })
  );
  await page.route(origin + 'api/agents?details=design-step', (r) =>
    r.fulfill({
      json: {
        version: 3,
        parentState: 'coordinating',
        stages: handoffStages,
        profiles: [],
        events: [],
        steps: handoffStages.map((s, i) => ({
          stage: s.id,
          task: s.id + '-step',
          child: s.id,
          agent: s.agentId,
          attempt: 1,
          status: 'completed',
          started: stamp(6 - 2 * i),
          finished: stamp(5 - 2 * i),
          summary: i ? 'The picker is ready for implementation.' : 'The release brief is ready.'
        })),
        teamPosts: [
          {
            role: 'you',
            id: 'chime',
            text: 'Keep the picker keyboard accessible.',
            at: stamp(2),
            delivery: 'sent'
          },
          {
            role: 'uuli',
            id: 'reply',
            at: stamp(1),
            text: 'I’ll include keyboard navigation in the brief for Byte.'
          }
        ]
      }
    })
  );
  await page.setViewportSize({ width: 1250, height: 820 });
  await showTeam();
  await team.getByText('Coordinating next steps', { exact: true }).waitFor();
  await team.getByText('Sent to Leo mid-turn').waitFor();
  await team
    .getByRole('article')
    .filter({ hasText: 'keyboard navigation' })
    .getByRole('heading', { name: 'Leo' })
    .waitFor();
  assert.equal(await page.getByText('2 of 2 complete').count(), 0);
  assert.equal(await page.getByText('2 parallel steps').count(), 0);
  // Sample live styles. A still screenshot cannot catch a missing spin keyframe.
  await page.mouse.move(0, 0);
  const leadLink = page.getByRole('link', {
    name: /Open parent chat · Leo · Coordinating next steps/
  });
  const rings = page.locator('.activity-spinner:visible');
  assert.equal(await rings.count(), 3);
  const motion = await rings.evaluateAll(async (elements) => {
    const read = () => elements.map((el) => getComputedStyle(el).transform);
    const before = read();
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return read().every(
      (after, i) =>
        after !== 'none' &&
        after !== before[i] &&
        getComputedStyle(elements[i]).borderInlineEndColor === 'rgba(0, 0, 0, 0)'
    );
  });
  assert.ok(motion, 'the header, coordinator card and team feed should visibly rotate');
  assert.ok(
    await leadLink.evaluate((el) => {
      const pulse = el.getAnimations()[0];
      if (!pulse?.effect || pulse.playState !== 'running') return false;
      pulse.pause();
      pulse.currentTime = 0;
      const base = getComputedStyle(el).backgroundColor;
      const ink = getComputedStyle(el).color;
      pulse.currentTime = Number(pulse.effect.getTiming().duration);
      const changed =
        base !== getComputedStyle(el).backgroundColor && ink === getComputedStyle(el).color;
      pulse.play();
      return changed;
    })
  );
  await page.emulateMedia({ reducedMotion: 'reduce' });
  assert.equal(await leadLink.evaluate((el) => el.getAnimations({ subtree: true }).length), 0);
  assert.ok(await rings.evaluateAll((items) => items.every((el) => !el.getAnimations().length)));
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await mapShot('coordinating');
  await switchMap.click();
  await workMap.getByRole('link', { name: /Leo.*Coordinating next steps/ }).waitFor();
  await workMap.getByRole('button', { name: /2 .*Art/ }).waitFor();
  await mapShot('lead');
  // A short plan fits the entire viewport, but can still be dragged by a node.
  await page.setViewportSize({ width: 1760, height: 1100 });
  await fit.click();
  const small = workMap.getByRole('button', { name: /2 .*Art/ });
  const smallBounds = await small.boundingBox();
  const smallFrame = await canvas.locator('.frame').boundingBox();
  const available = await canvas.boundingBox();
  assert(
    smallBounds &&
      smallFrame &&
      available &&
      smallFrame.width < available.width &&
      smallFrame.height < available.height
  );
  const x = smallBounds.x + smallBounds.width / 2,
    y = smallBounds.y + smallBounds.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 67, y + 45, { steps: 7 });
  await page.mouse.up();
  const moved = await small.boundingBox();
  assert(
    moved &&
      Math.abs(moved.x - smallBounds.x - 67) < 2 &&
      Math.abs(moved.y - smallBounds.y - 45) < 2
  );
  await fit.click();
  assert.deepEqual(await small.boundingBox(), smallBounds);
  await wheelZoom(x, y);
  await fit.click();

  // The design runs independently. Four builders each get both the initial
  // brief and its breakdown. The map should stay centred on a large display.
  const sharedStages = [
    ...handoffStages,
    { id: 'scope', agentId: lead.id, name: 'Split the implementation', dependsOn: ['plan'] },
    ...['Theme picker', 'Keyboard shortcuts', 'Colour settings', 'Local preview'].map(
      (name, i) => ({
        id: 'task' + i,
        agentId: 'builtin-builder',
        name,
        dependsOn: ['plan', 'scope']
      })
    )
  ];
  await page.route(origin + 'api/agents?folder=*', (r) =>
    r.fulfill({
      json: [
        {
          id: 'b&c',
          version: 4,
          task: 'task0-step',
          parent: 'demo',
          parentState: 'coordinating',
          managed: true,
          paths: true,
          title: 'Build the theme picker',
          stage: sharedStages[3].name,
          status: 'running',
          runstate: 'running',
          child: 'task0',
          started: stamp(8),
          agent: 'builtin-builder',
          chain: sharedStages.map((s) => s.name),
          idx: 3,
          tokens: '8700',
          cli: 'codex'
        }
      ]
    })
  );
  await page.route(origin + 'api/agents?details=task0-step', (r) =>
    r.fulfill({
      json: {
        version: 4,
        parentState: 'coordinating',
        stages: sharedStages,
        profiles: [],
        events: [],
        steps: sharedStages.map((s, i) => ({
          stage: s.id,
          task: s.id + '-step',
          child: s.id,
          agent: s.agentId,
          attempt: 1,
          status: i < 3 ? 'completed' : 'running',
          started: stamp(i < 2 ? 8 : i === 2 ? 5 : 2),
          finished: i < 2 ? stamp(6) : i === 2 ? stamp(3) : undefined,
          summary: [
            'The feature brief is ready.',
            'The picker design is ready.',
            'The work is split into four assignments.'
          ][i]
        }))
      }
    })
  );
  await page.setViewportSize({ width: 2400, height: 1600 });
  await showTeam();
  await switchMap.click();
  await workMap.waitFor();
  await page.evaluate(() => document.documentElement.classList.remove('dark'));
  const firstBuilder = workMap.getByRole('button', { name: /3a .*Byte/ });
  await firstBuilder.click();
  assert.equal(await nodes.count(), 7);
  assert.equal(await edges.count(), 5);
  const inputs = selectedStep.getByRole('button', { name: /Select input/ });
  assert.equal(await inputs.count(), 2);
  const bounds = await nodes.evaluateAll((items) => {
    const container = items[0].closest('[aria-label="Team work map"]')!.getBoundingClientRect();
    const rects = items.map((el) => el.getBoundingClientRect());
    const centre = (r: DOMRect) => r.left + r.width / 2;
    return {
      offset: Math.abs((centre(rects[0]) + centre(rects[1])) / 2 - centre(container)),
      pitch: centre(rects[4]) - centre(rects[3]),
      top: rects[0].top - container.top,
      bottom: container.bottom - rects[6].bottom
    };
  });
  assert.ok(bounds.offset < 2 && bounds.pitch > 130 && bounds.pitch < 300);
  assert.ok(Math.abs(bounds.top - bounds.bottom) < 180);
  await mapShot('wide');
  await page.setViewportSize({ width: 1440, height: 920 });
  await mapShot('shared');
  await inputs.first().click();
  assert.equal(await openSelected.getAttribute('href'), '/chats/plan');
  await firstBuilder.click();
  await inputs.last().click();
  assert.equal(await openSelected.getAttribute('href'), '/chats/scope');

  {
    // The workbench opens the same team view, scoped to just this parent.
    const builds = sharedStages.slice(3).map((s) => s.id);
    const later = [
      ...sharedStages,
      { id: 'combine', name: 'Combine work', agentId: lead.id, dependsOn: builds },
      {
        id: 'check',
        name: 'Review changes',
        agentId: 'builtin-reviewer',
        dependsOn: [...builds, 'combine', 'scope', 'plan']
      },
      ...Array.from({ length: 7 }, (_, i) => ({
        id: 'skin' + i,
        name: 'Theme ' + (i + 1),
        agentId: 'builtin-builder',
        dependsOn: ['design', 'check']
      }))
    ];
    const initialComment = 'I’m checking the contrast of each theme before the next handoff.';
    let update = initialComment;
    await page.route(origin + 'api/agents?library*', (r) =>
      r.fulfill({ json: { agents, profiles: [], workflows: [] } })
    );
    await page.route(origin + 'api/agents?folder=my+folder&parent=demo&workerRun=b%26c', (r) =>
      r.fulfill({
        json: [
          {
            id: 'b&c',
            parent: 'demo',
            parentAgent: lead,
            parentState: 'coordinating',
            version: 5,
            task: 'skin0-step',
            idx: 9,
            title: 'Build the theme picker',
            chain: later.map((s) => s.name),
            stage: later[9].name,
            agent: 'builtin-builder',
            cli: 'codex',
            status: 'running',
            runstate: 'running',
            started: stamp(12),
            tokens: '9500',
            managed: true,
            paths: true,
            child: 'skin0'
          }
        ]
      })
    );
    await page.route(origin + 'api/agents?folder=my+folder&parent=demo&workerRun=other', (r) =>
      r.fulfill({
        json: [
          {
            id: 'other',
            parent: 'demo',
            title: 'Review the launch',
            version: 1,
            runstate: 'completed',
            status: 'completed',
            task: 'launch-step',
            started: stamp(9),
            finished: stamp(1),
            idx: 0,
            chain: ['Review'],
            tokens: '300'
          }
        ]
      })
    );
    await page.route(origin + 'api/agents?details=launch-step', (r) =>
      r.fulfill({
        json: {
          version: 1,
          stages: [later[0]],
          profiles: [],
          events: [],
          steps: [],
          teamPosts: [
            { id: 'summary', role: 'uuli', at: stamp(1), text: 'Launch review complete.' }
          ]
        }
      })
    );
    const samplePath = 'src/theme picker/contrast.ts';
    let patchReads = 0;
    await page.route(origin + 'api/agents?details=skin0-step&path=*', (r) => {
      const path = new URL(r.request().url()).searchParams.get('path');
      patchReads++;
      if (path === samplePath)
        return r.fulfill({ json: { patch: '@@ -1 +1 @@\n-const shade = 2;\n+const shade = 4;' } });
      return r.fulfill({ status: 409 });
    });
    await page.route(origin + 'api/agents?details=skin0-step', (r) =>
      r.fulfill({
        json: {
          version: 5,
          receipt: {
            changedFiles: [
              { path: samplePath, added: 1, removed: 1 },
              { path: 'src/retired.ts', added: 0, removed: 2 }
            ]
          },
          parentState: 'coordinating',
          parentActivity: {
            started: Date.now() - 8000,
            at: Date.now() - 5000,
            status: 'Checking the local preview',
            updates: [
              { id: 'activity-comment', role: 'uuli', at: stamp(1), text: initialComment },
              ...(update === initialComment
                ? []
                : [{ id: 'next-comment', role: 'uuli', at: stamp(0), text: update }])
            ]
          },
          teamHistory: [
            {
              id: 'post-a',
              task: 'skin0-step',
              text: 'I started the first theme.\n\n' + 'Contrast details. '.repeat(24),
              at: stamp(3)
            },
            ...(update === initialComment
              ? []
              : [
                  {
                    id: 'post-b',
                    task: 'skin0-step',
                    text: 'The contrast fix is in.',
                    at: stamp(1)
                  }
                ])
          ],
          stages: later,
          profiles: [],
          events: [],
          steps: later.map((s, i) => {
            const start = i < 2 ? 12 : i === 2 ? 10 : i < 7 ? 8 : i === 7 ? 6 : i === 8 ? 4 : 2;
            return {
              stage: s.id,
              task: s.id + '-step',
              child: s.id,
              agent: s.agentId,
              attempt: 1,
              ms: i < 14 ? 1000 : 0,
              tokens: i < 9 ? 1000 : i < 14 ? 100 : 0,
              started: i < 14 ? stamp(start) : undefined,
              finished: i < 9 ? stamp(start - 1) : undefined,
              status: i < 9 ? 'completed' : i < 14 ? 'running' : 'queued',
              summary: i < 9 ? s.name + ' is ready.' : undefined
            };
          })
        }
      })
    );
    async function openTeams(active: number, pair = false) {
      await page.goto(destination);
      await page.addStyleTag({ content: reviewStyles });
      await page.evaluate(
        async ({ active, pair }) => {
          const url = '/fixture.js';
          const { mount, TeamPanel, teamDraftsKey } = await import(url);
          const runs = ['Build the theme picker', 'Review the launch'].map((title, i) => ({
            id: i ? 'other' : 'b&c',
            parent: 'demo',
            folder: 'my folder',
            title,
            runstate: i < active ? 'running' : 'completed',
            status: i < active ? 'running' : 'completed',
            stages: [{ name: 'Work', agent: 'Byte', attempts: [], children: [] }],
            idx: 0
          }));
          runs.push({ ...runs[0], parent: 'elsewhere', id: 'hidden', title: 'Unrelated team' });
          const drafts = new Map();
          if (pair) document.body.style.display = 'flex';
          for (let i = 0; i < (pair ? 2 : 1); i++) {
            const target = pair
              ? document.body.appendChild(document.createElement('div'))
              : document.body;
            if (pair) target.style.cssText = 'inline-size:50%;block-size:100%';
            mount(TeamPanel, {
              target,
              context: new Map([[teamDraftsKey, drafts]]),
              props: {
                parent: 'demo',
                runs,
                close: () => {
                  document.title = 'Closed';
                }
              }
            });
          }
        },
        { active, pair }
      );
    }
    await page.setViewportSize({ width: 458, height: 880 });
    await openTeams(1);
    await team.getByText(update).waitFor();
    await team.getByText('Checking the local preview').waitFor();
    await team
      .getByRole('article')
      .filter({ hasText: update })
      .getByRole('heading', { name: 'Leo' })
      .waitFor();
    const sendTeam = team.getByRole('button', { name: 'Send to team' });
    assert(await sendTeam.isDisabled());
    await composer.fill('Draft in the team panel');
    assert(await sendTeam.isEnabled());
    await team.getByText('I started the first theme.').waitFor();
    const report = team.getByRole('article').filter({ hasText: 'I started the first theme.' });
    await report.getByRole('button', { name: 'Read more' }).click();
    assert.match(await report.innerText(), /Contrast details/);
    update = 'All seven themes passed the contrast check.';
    await team.getByText(update).waitFor();
    await team.getByText('The contrast fix is in.').waitFor();
    assert.match(await report.innerText(), /Contrast details/);
    assert.equal(await team.getByText(initialComment).count(), 1);
    assert.equal(await team.getByText('I started the first theme.').count(), 1);
    assert.equal(await composer.inputValue(), 'Draft in the team panel');
    const liveButton = team.getByRole('button', { name: /5 steps running/ });
    assert.equal(await liveButton.getAttribute('aria-expanded'), 'false');
    await liveButton.click();
    assert.equal(await team.getByRole('group', { name: /Worker activity/ }).count(), 5);
    await liveButton.click();
    assert.equal(await team.getByRole('group', { name: /Worker activity/ }).count(), 0);
    await mapShot('docked');
    const chooseTeam = page.getByRole('button', { name: /Select team · Build the theme picker/ });
    await page.getByRole('button', { name: 'Time & tokens', exact: true }).click();
    await page.getByRole('region', { name: 'Usage summary' }).getByTitle('9,500 tokens').waitFor();
    await mapShot('team-usage');
    await page.getByRole('button', { name: 'Close time and tokens' }).click();
    const filter = page.getByRole('group', { name: 'Filter team updates' });
    await filter.getByRole('button', { name: 'More workers' }).click();
    await page.getByRole('button', { name: /Theme 1 / }).click();
    await team.getByText('The contrast fix is in.').waitFor();
    assert.equal(await team.getByText(initialComment).count(), 0);
    await team.getByRole('button', { name: 'All workers' }).click();
    await page.getByRole('radio', { name: 'Progress', exact: true }).click();
    await page
      .locator('aside.expanded')
      .getByRole('link', { name: /Open parent chat/ })
      .waitFor();
    assert(await composer.isHidden());
    const progressPane = page.locator('aside.expanded');
    assert.equal(
      await progressPane.getByText(/^(Workspace|Time & tokens|Save as workflow)/).count(),
      0
    );
    await page.getByRole('button', { name: 'Time & tokens', exact: true }).click();
    await page.getByRole('region', { name: 'Usage summary' }).waitFor();
    await page.getByRole('button', { name: 'Close time and tokens' }).click();
    await progressPane.waitFor();
    await mapShot('progress');
    const diffTab = page.getByRole('radio', { name: 'Diff', exact: true });
    const teamDiff = page.getByRole('region', { name: 'Team diff' });
    await diffTab.click();
    assert(await composer.isHidden());
    await teamDiff.getByRole('heading', { name: '2 changed files' }).waitFor();
    const file = teamDiff.getByRole('button', { name: /contrast.ts/ });
    assert.equal(patchReads, 0);
    await file.click();
    await teamDiff.getByRole('region', { name: 'Changed lines' }).waitFor();
    assert.match(await teamDiff.innerText(), /const shade = 4;/);
    await teamDiff.getByRole('radio', { name: 'Split', exact: true }).click();
    await teamDiff.locator('.line.split .added').waitFor();
    await teamDiff.getByRole('radio', { name: 'Unified', exact: true }).click();
    await teamDiff.locator('.line:not(.split) .added').waitFor();
    assert.equal(patchReads, 1);
    await mapShot('team-diff');
    if (!(await file.isVisible()))
      await teamDiff.getByRole('button', { name: 'Files', exact: true }).click();
    await teamDiff.getByRole('button', { name: /retired.ts/ }).click();
    await teamDiff.getByText(/No tracked diff available/).waitFor();
    if (!(await file.isVisible()))
      await teamDiff.getByRole('button', { name: 'Files', exact: true }).click();
    assert.equal(await file.getAttribute('aria-expanded'), 'false');
    await page.getByRole('radio', { name: 'Progress', exact: true }).click();
    await page.setViewportSize({ width: 1024, height: 640 });
    assert(
      await page.locator('aside.expanded').evaluate((pane) => {
        const rect = pane.getBoundingClientRect();
        const parent = pane.parentElement!.getBoundingClientRect();
        return (
          pane.scrollHeight > pane.clientHeight &&
          rect.width === parent.width &&
          rect.right === parent.right
        );
      })
    );
    await page.getByRole('radio', { name: 'Map', exact: true }).click();
    await workMap.waitFor();
    await page.setViewportSize({ width: 1800, height: 1450 });
    const theme = workMap.getByRole('button', { name: /6a .*Byte/ });
    await theme.click();
    const inspector = page.getByRole('region', { name: 'Step details' });
    await inspector.getByRole('heading', { name: 'Theme 1' }).waitFor();
    await inspector.getByText('The contrast fix is in.').waitFor();
    assert.equal(
      await inspector.getByRole('link', { name: 'Open Byte’s chat' }).getAttribute('href'),
      '/chats/skin0'
    );
    await inspector.getByRole('button', { name: '100 tokens' }).click();
    await page.getByRole('button', { name: 'Close time and tokens' }).click();
    await inspector.getByRole('button', { name: /From · Scout/ }).click();
    await inspector.getByRole('heading', { name: 'Review changes' }).waitFor();
    await inspector.getByRole('button', { name: /Handed to · Byte · Theme 1$/ }).click();
    await inspector.getByRole('button', { name: 'Stop team run' }).click();
    await inspector.getByRole('button', { name: 'Cancel' }).click();
    await inspector.getByRole('button', { name: 'Back to map' }).click();
    await theme.waitFor();
    await mapShot('later');
    await page.setViewportSize({ width: 364, height: 800 });
    await page.getByRole('radio', { name: 'Chat', exact: true }).click();
    await composer.waitFor();
    assert.equal(await composer.inputValue(), 'Draft in the team panel');
    await chooseTeam.click();
    await page.getByRole('button', { name: 'Team activity', exact: true }).click();
    await page.getByRole('heading', { name: 'Team activity' }).waitFor();
    assert.equal(await page.getByText('Unrelated team').count(), 0);
    await mapShot('teams');
    await page.getByRole('button', { name: /Open team chat · Build the theme picker/ }).click();
    assert.equal(await composer.inputValue(), 'Draft in the team panel');
    await report.waitFor();
    assert.match(await report.innerText(), /Contrast details/);
    await report.getByRole('button', { name: 'Show less' }).click();
    assert.doesNotMatch(await report.innerText(), /Contrast details/);
    await page.getByRole('button', { name: 'Close teams' }).click();
    assert.equal(await page.title(), 'Closed');
    for (const active of [0, 2]) {
      await openTeams(active);
      await composer.waitFor();
      await chooseTeam.click();
      assert.equal(await page.getByRole('button', { name: /Open team chat/ }).count(), 2);
    }
    await page.getByRole('button', { name: /Open team chat · Build the theme picker/ }).click();
    await team.getByText(update).waitFor();

    await page.setViewportSize({ width: 860, height: 540 });
    await openTeams(2, true);
    await composer.nth(1).waitFor();
    await composer.first().fill('Shared draft');
    assert.equal(await composer.nth(1).inputValue(), 'Shared draft');
    await page.getByRole('radio', { name: 'Progress', exact: true }).nth(1).click();
    assert.equal(await composer.count(), 1);
    await page.getByRole('heading', { name: 'Team progress' }).waitFor();
    await mapShot('pair');
    await diffTab.nth(1).click();
    await file.click();
    await teamDiff.getByRole('region', { name: 'Changed lines' }).waitFor();
    assert.match(await teamDiff.innerText(), /const shade = 4;/);
    await teamDiff.getByRole('radio', { name: 'Split', exact: true }).click();
    await teamDiff.locator('.line.split .added').waitFor();
    await teamDiff.getByRole('radio', { name: 'Unified', exact: true }).click();
    await teamDiff.locator('.line:not(.split) .added').waitFor();
    assert.equal(await composer.count(), 1);
    assert.equal(await composer.inputValue(), 'Shared draft');
    await mapShot('pair-diff');
    await page.getByRole('radio', { name: 'Map', exact: true }).nth(1).click();
    await workMap.waitFor();
    assert.equal(await composer.inputValue(), 'Shared draft');
    await mapShot('pair-map');
    assert(
      await workMap.locator('button[data-node][aria-pressed=true]').evaluate((node) => {
        const rect = node.getBoundingClientRect();
        const viewport = node.closest('.canvas')!.getBoundingClientRect();
        return rect.height >= 50 && rect.top >= viewport.top && rect.bottom <= viewport.bottom;
      })
    );
    const card = await theme.boundingBox();
    assert(card);
    const x = card.x + card.width / 2,
      y = card.y + card.height / 2;
    await wheelZoom(x, y);
    await page.mouse.move(x, y);
    const position = await offset();
    await page.mouse.down();
    await page.mouse.move(x - 15, y - 10, { steps: 4 });
    await page.mouse.up();
    assert((await offset())[0] >= position[0] + 12);
    assert(await inspector.isHidden());
    await theme.click();
    await inspector.getByRole('heading', { name: 'Theme 1' }).waitFor();
    await mapShot('pair-detail');
    await inspector.getByRole('button', { name: 'Back to map' }).click();
    await workMap.getByRole('button', { name: 'Reset zoom to 100%' }).click();
    await workMap.getByText('100%').waitFor();
    await workMap.getByRole('button', { name: 'Fit map to window' }).click();
    await theme.click();
    await inspector.getByRole('button', { name: 'Updates' }).click();
    await team.nth(1).getByRole('button', { name: 'All workers' }).waitFor();
    await team.nth(1).getByText('The contrast fix is in.').waitFor();
    await chooseTeam.nth(1).click();
    await page.getByRole('button', { name: /Open team chat · Review the launch/ }).click();
    await page.getByText('Launch review complete.').waitFor();
    assert.equal(await composer.first().inputValue(), 'Shared draft');
    assert.equal(await composer.nth(1).inputValue(), '');
    await composer.nth(1).fill('Separate draft');
    await diffTab.nth(1).click();
    await teamDiff.getByText('No file changes reported for this step.').waitFor();
    assert.equal(await teamDiff.locator('pre').count(), 0);
    await page.getByRole('button', { name: /Select team · Review the launch/ }).click();
    await page.getByRole('button', { name: /Open team chat · Build the theme picker/ }).click();
    assert.equal(await composer.nth(1).inputValue(), 'Shared draft');
  }
  assert.deepEqual(errors, []);
  console.log(
    'Verified editing, save, reopen, out-of-order progress, parallel numbering, folding and navigating the work map, shared starting copies, scoped team access, profile selection and launch approval, folder saves, first-chat setup, watch links, switching workers, numbered mentions, live activity separate from posts, return to team chat, direct send, retry, the parent reply and the run overview.'
  );
} finally {
  await browser.close();
}
