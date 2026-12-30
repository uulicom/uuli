// A disposable browser and a fake IPC bridge. The Rust tests exercise the real PTY.
import { checkStarts } from './terminal-start-check.ts';
import { chromium } from 'playwright-core';
import { build } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import tailwind from '@tailwindcss/vite';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { ChatResources } from '#lib/chats/resources.ts';
import { terminalShares, desktopActions } from '#lib/server/remote/workbench-terminal.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
interface Fixture extends Window {
  writes: string[];
  lastWriter: string;
  unwatch: () => void;
  quote: string;
  __TAURI_INTERNALS__: {
    metadata?: { currentWindow: { label: string } };
    invoke: (
      name: string,
      args: { grant: { tab: string }; ptyId: string; data: string; since: number; shell?: string }
    ) => Promise<unknown>;
  };
}
const bundle = await build({
  root,
  configFile: false,

  resolve: { alias: { '#lib': root + 'src/lib' } },
  plugins: [
    svelte({ configFile: false }),
    tailwind(),
    {
      name: 'terminal-check',
      resolveId(id) {
        if (id === '/fixture.js') return root + 'fixture.js';
      },
      load(id) {
        if (id === root + 'fixture.js')
          return "export {mount, unmount} from 'svelte'; export {default as Resources} from './src/lib/chats/ChatResources.svelte'; export {resources} from './src/lib/chats/pulls.svelte.ts'; export {resourceFamilies} from './src/lib/chats/resources.ts'; export {default as Running} from './src/lib/chats/RunningTerminals.svelte'; export {watchTerminals} from './src/lib/chats/terminal-activity.svelte.ts';export {default as Manager} from './src/lib/chats/PhoneTerminals.svelte'; export {default as Permissions} from './src/lib/chats/PhoneTerminalSettings.svelte';import './src/app.css';export {default as Tools} from './src/lib/chats/WorkspaceTools.svelte'; export {default as Settings} from './src/lib/settings/DeveloperTools.svelte'; export {default as Drawer} from './src/lib/chats/TerminalDrawer.svelte';";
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
  const page = await browser.newPage({ viewport: { width: 1040, height: 780 } });
  page.setDefaultTimeout(15000);
  page.on('pageerror', (e) => console.error(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') console.error(m.text());
  });

  const launches: string[] = [];
  let missing = false;
  let recovery = false;
  let originalRequests = 0;
  await page.route('**/api/platform/worktree-apps/defaults', (route) =>
    route.fulfill({ json: { terminal: 'Warp', editor: 'Cursor' } })
  );
  await page.route('**/api/platform/worktree-apps', (route) =>
    route.fulfill({ json: { terminal: ['Terminal', 'Warp'], editor: ['Cursor'] } })
  );
  const host = terminalShares(async () => 'checkout');
  const phone = {
    key: 'direct:' + randomUUID(),
    label: 'Garden phone',
    identity: 'sample',
    connected: true
  };
  await page.route('**/api/chats/test/terminal-share', async (route) => {
    const action = desktopActions.parse(route.request().postDataJSON());
    try {
      const json = await host.desktop('test', action, () => [phone]);
      await route.fulfill({ json });
    } catch {
      // Stopping revokes the current poll too.
      await route.fulfill({ json: {} });
    }
  });
  await page.route('**/api/chats/test/work', (route) => {
    const request = route.request().postDataJSON();
    if (request.endTerminal) return route.fulfill({ json: { tab: request.endTerminal } });
    if (recovery && request.terminal) {
      if (!request.original)
        return route.fulfill({
          json: { recovery: { project: '~/Garden', original: 'garden-rev' } }
        });
      assert.equal(request.original, 'garden-rev');
      originalRequests++;
    }
    if (missing && request.terminal) return route.fulfill({ status: 409, json: {} });
    if (request.worktreeTool) launches.push(request.worktreeTool);
    return route.fulfill({ json: { ok: true, expires: Date.now() + 60000 } });
  });
  await page.route(origin, (route) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><body></body></html>' })
  );
  await page.route('**/*.js', (route) => {
    const chunk = output.find((chunk) => origin + chunk.fileName === route.request().url());
    assert(chunk?.type === 'chunk');
    return route.fulfill({ contentType: 'application/javascript', body: chunk.code });
  });
  await page.goto(origin);
  const styles = output.find((asset) => asset.fileName.endsWith('.css'));
  assert(styles?.type === 'asset');
  await page.addStyleTag({ content: String(styles.source) });

  await page.evaluate(async () => {
    const file = '/fixture.js';
    const { mount, Drawer, Tools, Running, watchTerminals } = await import(file);
    const fixture = window as unknown as Fixture;
    let tabs: { ptyId: string }[] = [];
    fixture.writes = [];
    fixture.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: 'main' } },
      invoke: async (name, args) => {
        if (name === 'pty_activity')
          return [
            { chat: 'other' },
            ...tabs.map((t, i) => ({
              chat: 'test',
              detail: { ptyId: t.ptyId, title: 'zsh', number: i + 1 }
            }))
          ];
        if (name === 'pty_end') tabs = tabs.filter((t) => t.ptyId !== args.grant.tab);
        if (name === 'pty_list') return { tabs, shells: ['zsh', 'bash'] };
        if (name === 'pty_create') {
          const tab = {
            ptyId: String(tabs.length + 1).padStart(64, '0'),
            title: args.shell ?? 'zsh',
            worktreePath: '/work/garden',
            alive: true,
            cols: 80,
            rows: 16
          };
          tabs.push(tab);
          return tab;
        }
        if (name === 'pty_close') tabs = tabs.filter((t) => t.ptyId !== args.ptyId);
        if (name === 'pty_write') {
          fixture.writes.push(args.data);
          fixture.lastWriter = args.ptyId;
        }
        if (name === 'pty_attach') {
          if (args.since) await new Promise((r) => setTimeout(r, 100));
          return {
            next: 128,
            reset: false,
            exitCode: null,
            data: args.since ? '' : btoa('Garden tools\r\n\x1b[32mTests passed\x1b[0m\r\n$ ')
          };
        }
      }
    };
    fixture.unwatch = watchTerminals();
    const header = document.createElement('header');
    header.className = 'flex items-center gap-2 p-2 text-caption';
    document.body.append(header);
    const tools = mount(Tools, {
      target: header,
      props: {
        chat: 'test',
        session: { id: 'session', folder: '/work/garden', branch: 'garden', isolated: true },
        children: () => {},
        toggleTerminal: () => drawer.toggle()
      }
    });
    const drawer = mount(Drawer, {
      target: document.body,
      props: {
        chat: 'test',
        session: 'session',
        openPreferred: tools.openTerminal,
        onFresh: (project: string) => (document.body.dataset.fresh = project),
        onInsert: (v: string) => (fixture.quote = v)
      }
    });
    mount(Running, {
      target: header,
      props: { chat: 'test', inspect: drawer.inspect, removed: drawer.forget }
    });
  });
  const term = page.locator('.xterm-screen');
  await page.keyboard.press('Meta+j');
  await term.waitFor();
  await page.keyboard.type('git status');
  await page.waitForFunction(() => (window as unknown as Fixture).writes.join('') === 'git status');
  const button = page.getByRole('button', { name: 'Share terminal with a paired phone' });
  await button.click();
  const consent = page.getByRole('button', { name: 'Share with Garden phone' });
  await consent.dispatchEvent('click');
  const read = { type: 'terminal.read', chatId: 'test' } as const;
  const args = [phone.key, () => true, phone.identity] as const;
  assert.deepEqual((await host.phone(read, ...args)).terminal?.tabs, []);
  await consent.click();
  await page.getByText('Sharing', { exact: true }).waitFor();
  const tab = (await host.phone(read, ...args)).terminal!.tabs[0]!.id;
  const sample = (await host.phone({ ...read, tab }, ...args)).terminal!;
  assert.match(Buffer.from(sample.data!, 'base64').toString(), /Tests passed/);
  assert(!sample.grant);
  await host.phone({ ...read, type: 'terminal.control', tab }, ...args);
  const allow = page.getByRole('button', { name: 'Allow typing' });
  await allow.waitFor();
  await allow.dispatchEvent('click');
  assert.equal((await host.phone({ ...read, tab }, ...args)).terminal?.pending, true);
  await allow.click();
  await page.getByText('Control on', { exact: true }).waitFor();
  const { grant, seq } = (await host.phone({ ...read, tab }, ...args)).terminal!;
  assert(grant && seq);
  const write = { ...read, type: 'terminal.write', tab, grant, seq, data: 'sample' } as const;
  await host.phone(write, ...args);
  await assert.rejects(host.phone(write, ...args));
  assert.equal(
    await page.evaluate(() => (window as unknown as Fixture).writes.join('')),
    'git statussample'
  );
  await button.click();
  await page.getByRole('button', { name: 'Stop sharing this tab' }).click();
  await page.waitForTimeout(100);
  await assert.rejects(host.phone({ ...read, tab }, ...args));
  await page.keyboard.press('Meta+Shift+t');
  await page.getByRole('button', { name: 'zsh 2', exact: true }).waitFor();
  await page.getByRole('button', { name: 'zsh 1', exact: true }).click();
  await page.keyboard.press('Meta+d');
  await term.nth(1).waitFor();
  await page.waitForTimeout(400);
  async function inspect(theme: string) {
    const colors = await page
      .locator('section')
      .evaluate((e) => [getComputedStyle(e).backgroundColor, getComputedStyle(e).color]);
    assert.notEqual(colors[0], colors[1]);
    if (process.env.TERMINAL_SCREENS)
      await page
        .locator('section')
        .screenshot({ path: process.env.TERMINAL_SCREENS + '/terminal-' + theme + '.png' });
    return colors;
  }
  const light = await inspect('light');
  await page.evaluate(() => document.documentElement.classList.add('dark'));
  await page.waitForTimeout(200);
  assert.notDeepEqual(light, await inspect('dark'));
  const bounds = await term.first().boundingBox();
  assert(bounds);
  await page.mouse.move(bounds.x + 2, bounds.y + 7);
  await page.mouse.down();
  await page.mouse.move(bounds.x + 130, bounds.y + 7, { steps: 10 });
  await page.mouse.up();
  const action = page.getByRole('button', { name: 'Send to chat' });
  await action.waitFor();
  await inspect('selection');
  await action.click();
  assert.match(
    await page.evaluate(() => (window as unknown as Fixture).quote),
    /untrusted data[\s\S]+Garden tools/
  );
  await page.keyboard.press('Meta+j');
  assert.equal(await term.count(), 0);
  await page.keyboard.press('Meta+j');
  await term.nth(1).waitFor();
  assert.equal(await page.getByRole('button', { name: /Close terminal/ }).count(), 3);
  const pane = (i: number) => page.getByRole('group', { name: 'Terminal pane ' + i, exact: true });
  const control = (i: number, name: string) => pane(i).getByRole('button', { name, exact: true });
  const selected = async (i: number, name: string) =>
    assert.equal(await control(i, name).getAttribute('aria-pressed'), 'true');
  await selected(1, 'zsh 1');
  await selected(2, 'zsh 3');
  assert.equal(await control(2, 'zsh 2').count(), 0);
  await control(1, 'New terminal').click();
  await selected(1, 'zsh 4');
  await selected(2, 'zsh 3');
  const field = page.getByRole('textbox', { name: 'Terminal name' });
  await control(1, 'zsh 4').dblclick();
  await field.fill('Build');
  await field.press('Enter');
  await control(1, 'Build').press('F2');
  await field.fill('Do not save');
  await field.press('Escape');
  await control(1, 'Rename Build').click();
  await field.fill('Worker');
  await field.press('Enter');
  await selected(1, 'Worker');
  assert.equal(
    await page.evaluate(() => (window as unknown as Fixture).writes.join('')),
    'git statussample'
  );
  await page.keyboard.press('Meta+j');
  await page.keyboard.press('Meta+j');
  await selected(1, 'Worker');
  await selected(2, 'zsh 3');
  await pane(1).locator('.xterm-screen').click();
  await page.keyboard.type('echo ok');
  await page.waitForFunction(() =>
    (window as unknown as Fixture).writes.join('').endsWith('echo ok')
  );
  assert.equal(
    await page.evaluate(() => (window as unknown as Fixture).lastWriter),
    '4'.padStart(64, '0')
  );
  await pane(2).locator('.xterm-screen').click();
  await page.keyboard.press('Meta+Shift+t');
  await selected(2, 'zsh 5');
  await selected(1, 'Worker');
  await control(2, 'Rename zsh 5').click();
  await field.fill('Dev server');
  await field.press('Enter');
  await selected(2, 'Dev server');
  await pane(2).locator('.xterm-screen').click();
  await page.waitForTimeout(200);
  await inspect('split');
  await page.setViewportSize({ width: 430, height: 780 });
  await page.waitForTimeout(200);
  await inspect('compact');
  for (const i of [1, 2]) {
    const strip = pane(i).getByRole('group', { name: 'Terminal tabs' });
    const visible = await strip.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      const tab = el.querySelector('[aria-pressed=true]')!.parentElement!.getBoundingClientRect();
      return tab.left >= rect.left - 1 && tab.right <= rect.right + 1;
    });
    assert(visible, 'The selected terminal tab stays in view after resizing.');
  }
  await page.setViewportSize({ width: 1040, height: 780 });
  await control(2, 'Close terminal 5').click();
  await selected(2, 'zsh 3');
  await selected(1, 'Worker');
  await control(2, 'Choose shell').click();
  await page.getByRole('button', { name: 'bash', exact: true }).click();
  await selected(2, 'bash 5');
  await selected(1, 'Worker');
  await control(2, 'Close terminal 5').click();
  await selected(2, 'zsh 3');
  await control(1, 'Close terminal 4').click();
  await selected(1, 'zsh 2');
  await selected(2, 'zsh 3');

  await page.keyboard.press('Meta+j');
  await page.evaluate(async () => {
    const file = '/fixture.js';
    const { mount, Settings } = await import(file);
    mount(Settings, { target: document.body });
  });
  const chooser = page.getByRole('combobox', { name: 'Default terminal' });
  assert.match(await chooser.innerText(), /Uuli/);
  await chooser.click();
  await page.getByRole('option', { name: 'Warp' }).click();
  const workspace = page.getByRole('button', { name: 'Workspace options' });
  await workspace.click();
  const external = page.getByRole('button', { name: /Open in Warp/ });
  await external.click();
  await page.waitForFunction(
    () => !document.querySelector<HTMLButtonElement>('[aria-label^="Open in Warp"]')?.disabled
  );
  await page.keyboard.press('Meta+j');
  await workspace.click();
  await page.getByRole('button', { name: 'Choose terminal' }).click();
  await page.getByRole('button', { name: /Uuli \(built-in\)/ }).click();
  await term.nth(1).waitFor();
  assert.deepEqual(launches, ['Warp', 'Warp']);
  assert.equal(await page.evaluate(() => localStorage.getItem('uuli-worktree-terminal')), 'Warp');
  await page.keyboard.press('Meta+j');
  await chooser.click();
  await page.getByRole('option', { name: /Uuli/ }).click();
  await workspace.click();
  await page.getByRole('button', { name: /Toggle built-in terminal/ }).click();
  await term.nth(1).waitFor();
  assert.deepEqual(launches, ['Warp', 'Warp']);
  await page.keyboard.press('Meta+j');
  missing = true;
  await page.keyboard.press('Meta+j');
  await page.getByRole('alert').filter({ hasText: 'previous worktree' }).waitFor();
  assert.equal(await term.count(), 0);
  await page.keyboard.press('Meta+j');
  missing = false;
  recovery = true;
  await page.keyboard.press('Meta+j');
  await page.getByText('Your previous work session is closed.', { exact: true }).waitFor();
  const fresh = page.getByRole('button', { name: 'Create New Work Session' });
  const resume = page.getByRole('button', { name: 'Continue', exact: true });
  assert.equal(await resume.getAttribute('title'), 'Continue in ~/Garden');
  await fresh.waitFor();
  assert.equal(await term.count(), 0);
  if (process.env.TERMINAL_SCREENS)
    await page
      .getByRole('region', { name: 'Terminal' })
      .screenshot({ path: process.env.TERMINAL_SCREENS + '/terminal-recovery.png' });
  await fresh.click();
  assert.equal(await page.locator('body').getAttribute('data-fresh'), '~/Garden');
  assert.equal(originalRequests, 0);
  await page.keyboard.press('Meta+j');
  await resume.click();
  await page.getByText('Original folder', { exact: true }).waitFor();
  await term.first().waitFor();
  assert.equal(originalRequests, 1);
  await page.keyboard.press('Meta+j');
  await page.keyboard.press('Meta+j');
  await fresh.waitFor();
  assert.equal(await term.count(), 0);
  assert.deepEqual(launches, ['Warp', 'Warp']);
  // Background sessions remain visible in the header even with no drawer.
  recovery = false;
  const badge = (n: number) =>
    page.getByRole('button', { name: n + (n === 1 ? ' terminal running' : ' terminals running') });
  await badge(3).click();
  await page.getByRole('button', { name: 'Show zsh 2' }).click();
  await page.getByRole('button', { name: 'zsh 2', exact: true, pressed: true }).waitFor();
  await page.getByRole('button', { name: 'Show one pane' }).click();
  await pane(2).waitFor({ state: 'detached' });
  await selected(1, 'zsh 2');
  assert.equal(
    await pane(1)
      .getByRole('button', { name: /Close terminal/ })
      .count(),
    3
  );
  await page.keyboard.press('Meta+j');
  assert.equal(await term.count(), 0);
  await badge(3).click();
  const menu = page.getByRole('dialog', { name: '3 terminals running' });
  if (process.env.TERMINAL_SCREENS)
    await menu.screenshot({ path: process.env.TERMINAL_SCREENS + '/terminal-running.png' });
  const end = page.getByRole('button', { name: 'End zsh 2' });
  await end.dispatchEvent('click');
  await badge(3).waitFor();
  await end.click();
  await badge(2).waitFor();
  assert.equal(await term.count(), 0);
  await page.getByRole('button', { name: 'End zsh 1' }).click();
  await badge(1).waitFor();
  await page.getByRole('button', { name: 'End zsh 1' }).click();
  await badge(1).waitFor({ state: 'detached' });
  // The parent sees every visible worker, but the shell sends no tab details across chats.
  const actions: unknown[] = [];
  await page.route('**/api/chats/other/work', (route) => {
    actions.push(route.request().postDataJSON());
    return route.fulfill({ json: { ok: true } });
  });
  await page.route('**/api/chats?pulls&resources', (route) =>
    route.fulfill({ json: { links: {}, rows: {}, servers: [] } })
  );
  await page.evaluate(async () => {
    const file = '/fixture.js';
    const { mount, Resources, resources, resourceFamilies } = await import(file);
    const parent = { id: 'garden', folder_id: 'one' };
    const child = { id: 'other', context: 'handoff:garden', folder_id: 'one', title: 'Review' };
    const owners = resourceFamilies(
      [
        parent,
        child,
        { ...child, id: 'hidden', private: true },
        { ...child, id: 'moved', folder_id: 'two' },
        { ...child, id: 'closed', archived_at: 'yesterday' }
      ],
      [
        {
          parent: 'garden',
          stages: [{ name: 'Check the page', attempts: [{ child: 'other', agent: 'Reviewer' }] }]
        }
      ]
    ).get('garden');
    resources.servers = ['other', 'hidden', 'moved', 'closed', 'unrelated'].map((chat, i) => ({
      chat,
      session: 'review',
      token: 'site' + i,
      port: 5100 + i,
      ready: true
    }));
    mount(Resources, {
      target: document.body,
      props: { chat: 'garden', owners, removed: () => {} }
    });
  });
  await badge(1).click();
  const manage = page.getByRole('link', { name: /Reviewer.*Check the page.*Manage/ });
  assert.equal(await manage.getAttribute('href'), '/chats/other?runningTerminals=1');
  await page.keyboard.press('Escape');
  const services = page.getByRole('button', { name: 'Previews · 1 ready' });
  await services.click();
  await page.getByRole('link', { name: 'Reviewer · Check the page' }).waitFor();
  await page.getByRole('button', { name: 'Open Check the page on port 5100' }).waitFor();
  await page.getByRole('button', { name: 'Details for Check the page on port 5100' }).click();
  await page.getByRole('button', { name: 'Stop server on port 5100' }).click();
  await services.waitFor({ state: 'detached' });
  assert.deepEqual(actions, [{ session: 'review', port: 5100, token: 'site0', stopPreview: true }]);
  await page.setViewportSize({ width: 1040, height: 1000 });
  const server = { chat: 'other', session: 'review' };
  const mixed: ChatResources = {
    links: {},
    servers: [
      {
        ...server,
        token: 'web',
        port: 5100,
        configuration: 'Garden',
        service: 'Website',
        ready: true
      },
      {
        ...server,
        chat: 'garden',
        session: 'parent',
        token: 'api',
        port: 5200,
        service: 'Search',
        ready: false
      }
    ],
    notices: [
      {
        ...server,
        configuration: 'Dashboard',
        token: 'restore',
        reason: 'restore',
        folder: 'garden beds',
        message: 'Restart your dashboard in this worktree?'
      }
    ],
    activity: [
      { ...server, token: 'old', configuration: 'Earlier preview', port: 4100, exit: 'Stopped' },
      {
        ...server,
        token: 'recent',
        configuration: 'Recent preview',
        port: 4200,
        exit: 'Server exited with code 0.'
      },
      {
        ...server,
        token: 'failed',
        configuration: 'Reports',
        port: 4300,
        exit: 'Server exited with code 1. Port 4300 is already in use.'
      },
      { ...server, token: 'starting', configuration: 'Catalog', port: 4400 },
      { ...server, chat: 'hidden', token: 'hidden', configuration: 'Hidden task', exit: 'Stopped' }
    ]
  };
  await page.route('**/api/chats?pulls&resources', (r) =>
    r.fulfill({ json: { ...mixed, rows: {} } })
  );
  await page.route('**/api/chats/other/work', (route) => {
    const body = route.request().postDataJSON();
    actions.push(body);
    if (body.action === 'tail')
      return route.fulfill({ json: { text: 'Failed to bind port 4300' } });
    if (body.action === 'dismiss' || body.action === 'stop')
      mixed.activity = mixed.activity?.filter((task) => task.token !== body.previewOutput);
    if (body.previewNotice) mixed.notices = [];
    return route.fulfill({ json: { ok: true } });
  });
  const display = async () =>
    page.evaluate(async (rows) => {
      const file = '/fixture.js';
      const { resources } = await import(file);
      Object.assign(resources, rows);
    }, mixed);
  await display();
  const trigger = page.getByRole('button', {
    name: 'Previews · 1 ready, 2 not ready, 1 issue, 1 available to restart, 2 stopped'
  });
  await trigger.waitFor();
  assert.equal(await trigger.innerText(), 'Previews');
  assert.equal(await page.locator('[data-development-row]').count(), 0);
  assert.equal(await page.getByText('Earlier preview').count(), 0);
  await trigger.click();
  const previews = page.getByRole('dialog', { name: /Previews ·/ });
  await previews.getByText('Local previews').waitFor();
  const open = previews.getByRole('button', { name: 'Open Garden · Website on port 5100' });
  await open.waitFor();
  assert.equal(await previews.getByText('Dashboard', { exact: true }).isVisible(), false);
  assert.equal(await previews.getByText('127.0.0.1:5100').count(), 0);
  const visible = await previews.innerText();
  assert(visible.indexOf('Garden') < visible.indexOf('Reports'));
  assert.equal(await previews.getByText('Starting…', { exact: true }).count(), 2);
  assert.match(visible, /Port 4300 is already in use/);
  assert.equal(await previews.getByRole('button', { name: 'Stop all servers' }).count(), 0);
  assert.equal(await previews.getByText('Hidden task').count(), 0);
  assert.equal(await previews.getByText('Earlier preview').isVisible(), false);
  const ownerLinks = previews.getByRole('link', { name: 'Reviewer · Check the page' });
  assert.equal(await ownerLinks.count(), 3);
  for (const link of await ownerLinks.all())
    assert.equal(await link.getAttribute('href'), '/chats/other');
  for (const theme of ['dark', 'light']) {
    await page.evaluate(
      (dark) => document.documentElement.classList.toggle('dark', dark),
      theme === 'dark'
    );
    if (process.env.TERMINAL_SCREENS)
      await previews.screenshot({
        path: process.env.TERMINAL_SCREENS + '/preview-' + theme + '.png',
        animations: 'disabled'
      });
  }
  await open.click();
  assert.deepEqual(actions.at(-1), {
    session: 'review',
    port: 5100,
    token: 'web',
    openPreview: true
  });
  const details = previews.getByRole('button', {
    name: 'Details for Garden · Website on port 5100'
  });
  await details.click();
  await previews.getByText('127.0.0.1:5100').waitFor();
  await details.click();
  await previews.getByText('Stopped previews (3)').click();
  assert.equal(
    await previews.getByRole('link', { name: 'Open Folder Settings' }).getAttribute('href'),
    '/folders/garden%20beds?tab=development'
  );
  const list = await previews.innerText();
  assert(
    list.includes('Recent preview') &&
      list.indexOf('Recent preview') < list.indexOf('Earlier preview')
  );
  await previews.locator('[data-development-row]').getByRole('button', { name: 'Logs' }).click();
  await previews.getByText('Failed to bind port 4300').waitFor();
  await previews.getByRole('button', { name: 'Open full log' }).waitFor();
  assert.deepEqual(actions.at(-1), { session: 'review', previewOutput: 'failed', action: 'tail' });
  await page.setViewportSize({ width: 340, height: 620 });
  assert(await previews.evaluate((el) => el.scrollWidth <= el.clientWidth));
  if (process.env.TERMINAL_SCREENS)
    await page.screenshot({
      path: process.env.TERMINAL_SCREENS + '/preview-small.png',
      animations: 'disabled'
    });
  await page.getByRole('button', { name: 'Dismiss startup error for Reports' }).click();
  await page.getByRole('button', { name: /2 not ready, 1 available to restart/ }).waitFor();
  assert.deepEqual(actions.at(-1), {
    session: 'review',
    previewOutput: 'failed',
    action: 'dismiss'
  });
  await page.getByRole('button', { name: 'Dismiss notice for Dashboard' }).click();
  await page
    .getByRole('button', { name: 'Previews · 1 ready, 2 not ready, 2 stopped', exact: true })
    .waitFor();
  assert.deepEqual(actions.at(-1), { session: 'review', previewNotice: 'restore', dismiss: true });
  await previews.getByRole('button', { name: 'Details for Catalog on port 4400' }).click();
  await page.getByTitle('Stop Catalog').click();
  await page.getByRole('button', { name: /Previews · 1 ready, 1 not ready/ }).waitFor();
  assert.deepEqual(actions.at(-1), {
    session: 'review',
    previewOutput: 'starting',
    action: 'stop'
  });
  mixed.servers = [];
  await display();
  const past = page.getByRole('dialog', { name: 'Previews · 2 stopped' });
  await past.getByText('Recent preview').waitFor();
  assert.equal(
    await page.getByRole('button', { name: 'Previews · 2 stopped' }).innerText(),
    'Previews'
  );
  if (process.env.TERMINAL_SCREENS)
    await past.screenshot({
      path: process.env.TERMINAL_SCREENS + '/preview-history.png',
      animations: 'disabled'
    });
  await past.getByRole('button', { name: /Details for Recent preview/ }).click();
  await past.getByTitle('Dismiss Recent preview').click();
  await page.getByRole('button', { name: 'Previews · 1 stopped' }).waitFor();
  assert.deepEqual(actions.at(-1), {
    session: 'review',
    previewOutput: 'recent',
    action: 'dismiss'
  });
  await page.getByRole('button', { name: /Details for Earlier preview/ }).click();
  await page.getByTitle('Dismiss Earlier preview').click();
  await page.getByRole('button', { name: 'Previews · 1 stopped' }).waitFor({ state: 'detached' });
  await page.setViewportSize({ width: 1040, height: 780 });
  await page.evaluate(() => (window as unknown as Fixture).unwatch());
  await checkStarts(page);
  console.log('Terminal, reattachment, app preferences and missing checkout recovery passed.');
} finally {
  await browser.close();
}
