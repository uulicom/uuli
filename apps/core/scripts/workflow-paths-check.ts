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
  page.on('pageerror', (e) => errors.push(e.message));
  const batch: ChatBatch = {
    folder: 'fixture',
    base: 'main',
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
        title: 'Checkout',
        brief: 'Improve checkout.',
        chain: [
          { agentId: 'builtin-pm', goal: 'Plan', path: { after: [] }, gate: 'pause' },
          {
            agentId: 'builtin-builder',
            goal: 'Build',
            mode: 'ask',
            path: { after: [1], forEach: { max: 6, concurrency: 2 } }
          },
          {
            agentId: 'builtin-architect',
            goal: 'Combine',
            mode: 'ask',
            path: { after: [2], integrate: true }
          },
          {
            agentId: 'builtin-reviewer',
            goal: 'Review',
            mode: 'plan',
            path: { after: [3], filesFrom: 3, revisions: 2 }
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
      approved = !!choice?.combine && choice.chains?.[0][1].path?.forEach?.concurrency === 3;
      return route.fulfill({ json: { outcome: 'started' } });
    }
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
    await page.evaluate(
      async ({ template, agents, batch, chat }) => {
        const url = '/fixture.js';
        const { mount, Card, Launch } = await import(url);
        const props = chat
          ? { ask: { id: 'handoff-demo', code: 'fixture', chat: 'demo' }, batch }
          : {
              folder: 'fixture',
              library: {
                project: '~/Code/fixture',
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
  await mountReview(true);
  const launch = page.getByRole('button', { name: /Run team/ });
  assert(await launch.isDisabled());
  await page.locator('summary').filter({ hasText: 'Edit plan' }).click();
  await page.getByRole('spinbutton', { name: 'At once' }).fill('3');
  await page.getByRole('checkbox', { name: /Combine eligible text edits/ }).check();
  const sent = page.waitForResponse((r) => r.url().endsWith('permits/handoff-demo'));
  await launch.click();
  await sent;
  assert(approved);
  assert.deepEqual(errors, []);
  console.log(
    'Verified editing, save, reopen, out-of-order progress, parallel numbering and dynamic chat approval.'
  );
} finally {
  await browser.close();
}
