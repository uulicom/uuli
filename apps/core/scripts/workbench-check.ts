// Browser-only smoke test of the real layout, Projects, chat page, workbench and palette.
// The fixture intercepts every request. No user data, repository or shell is opened.
import assert from 'node:assert/strict';
import { chromium, webkit } from 'playwright-core';
import { build } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import tailwind from '@tailwindcss/vite';
import { fileURLToPath } from 'node:url';
import { mkdir } from 'node:fs/promises';

const root = fileURLToPath(new URL('../', import.meta.url));
const files: Record<string, string> = {
  'entry.js': `
    import './src/app.css'
    import {mount} from 'svelte'
    import Fixture from './Fixture.svelte'
    import {platform} from '#lib/platform.svelte.ts'
    import {loadChats} from '#lib/chats/store.svelte.ts'
    export async function start(){
       await platform.load()
       await loadChats()
       mount(Fixture,{target:document.body})
    }
  `,
  'Fixture.svelte': `
    <script>
      import Layout from './src/routes/(app)/+layout.svelte'
      import Chat from './src/routes/(app)/chats/[id]/+page.svelte'
      import Projects from './src/routes/(app)/projects/+page.svelte'
      const projects = location.pathname === '/projects'
    </script>
    <Layout>{#if projects}<Projects />{:else}<Chat />{/if}</Layout>
  `,
  'router.js': `
    export const page={params:location.pathname === '/projects' ? {} : {id:'chat'},url:new URL(location.href),state:{}}
    export const afterNavigate=()=>{}
    export const beforeNavigate=()=>{}
    export const goto=async path=>{document.body.dataset.destination=path}
    export const replaceState=()=>{}
  `
};
const bundle = await build({
  root,
  configFile: false,
  define: {
    __UULI_BUILD__: JSON.stringify('test'),
    __UULI_LOCAL_REVEAL_DIAGNOSTICS__: false,
    __UULI_VERSION__: JSON.stringify('0.0.20')
  },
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
      name: 'fixture',
      resolveId(id) {
        if (id.startsWith('./') && files[id.slice(2)]) return root + id.slice(2);
        if (id.startsWith(root) && files[id.slice(root.length)]) return id;
      },
      load(id) {
        if (id.startsWith(root)) return files[id.slice(root.length)];
      }
    }
  ],
  build: {
    write: false,
    cssCodeSplit: false,
    rolldownOptions: {
      input: root + 'entry.js',
      preserveEntrySignatures: 'strict',
      output: { entryFileNames: 'entry.js' }
    }
  },
  logLevel: 'error'
});
assert('output' in bundle);
const { output } = bundle;
const origin = 'http://127.0.0.1/';
const shots = process.env.WORKBENCH_SHOTS;
if (shots) await mkdir(shots, { recursive: true });
const browser = await (process.env.WORKBENCH_WEBKIT ? webkit : chromium).launch({
  executablePath: process.env.WORKBENCH_WEBKIT
    ? process.env.PLAYWRIGHT_WEBKIT_EXECUTABLE_PATH
    : process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
});
try {
  for (const os of ['darwin', 'win32', 'linux'])
    for (const scale of os === 'win32' ? [1, 1.25, 1.5] : [1]) {
      const mac = os === 'darwin';
      const mod = mac ? 'Meta' : 'Control';
      const page = await browser.newPage({
        viewport: { width: 1280, height: 800 },
        reducedMotion: 'reduce',
        deviceScaleFactor: scale
      });
      page.setDefaultTimeout(5000);
      const errors: string[] = [];
      page.on('pageerror', (e) => {
        errors.push(e.message);
        console.error(e.stack);
      });
      const row = {
        id: 'chat',
        title: 'Watering reminders',
        folder_id: 'plants',
        updated_at: '2026-01-15T09:30:00.000Z',
        project: 'garden',
        context: null
      };
      let project = true;
      let multipleFiles = false;
      let remote = false;
      let runs = 0;
      let writes = 0;
      await page.route('**/*', async (route) => {
        const req = route.request();
        const url = new URL(req.url());
        if (url.origin + '/' !== origin) return route.abort();
        const key = url.pathname;
        if (key === '/chats/chat' || key === '/projects')
          return route.fulfill({
            contentType: 'text/html',
            body: '<!doctype html><html><body style="height:100vh"></body></html>'
          });
        const chunk = output.find((item) => '/' + item.fileName === key);
        if (chunk)
          return route.fulfill(
            chunk.type === 'chunk'
              ? { contentType: 'application/javascript', body: chunk.code }
              : { body: Buffer.from(chunk.source) }
          );
        const json = (value: unknown) => route.fulfill({ json: value });
        if (key === '/api/platform')
          return json({
            os,
            worktreeDesktop: true,
            macDesktop: mac,
            linuxDesktop: os === 'linux',
            machine: mac ? 'Mac' : os === 'linux' ? 'computer' : 'PC',
            features: {},
            sample: false
          });
        if (key === '/api/chats')
          return json({ chats: [row], active: {}, links: {}, rows: {}, servers: [] });
        if (key === '/api/chats/folders')
          return json({
            folders: [
              {
                id: 'plants',
                name: 'Plants',
                position: 0,
                parent_id: null,
                created_at: row.updated_at
              }
            ]
          });
        if (key === '/api/chats/chat')
          return json({
            chat: row,
            messages: [
              { id: 'q', role: 'you', text: 'Show me the difference in my reminder schedule.' },
              {
                id: 'a',
                role: 'uuli',
                text: 'Basil now gets a reminder every two days. The other reminders are unchanged.'
              }
            ]
          });
        if (key === '/api/chats/chat/work') {
          if (req.method() === 'POST') {
            const body = req.postDataJSON();
            if (body.workspace)
              return json({
                ok: true,
                view: {
                  name: 'Garden',
                  actions: [
                    {
                      id: 'tests',
                      name: 'Run tests',
                      command: 'npm test',
                      revision: 'v1',
                      runIn: 'terminal'
                    }
                  ]
                }
              });
            if (body.projectAction) {
              assert.equal(body.projectAction.id, 'tests');
              runs++;
              return json({ task: 'Run tests', expires: Date.now() + 60000 });
            }
            return json({ ok: true, expires: Date.now() + 60000 });
          }
          return json({
            session: null,
            offers: [],
            project: project ? { path: '/Garden', shown: 'Garden' } : null
          });
        }
        if (key === '/api/projects/config') return json({ state: 'none' });
        if (key === '/api/projects')
          return json({
            projects: [{ id: 'garden', name: 'Garden', path: '~/Garden', code: true }],
            chats: project ? [row] : [],
            defaults: {}
          });
        if (key === '/api/chat-models')
          return json({
            profiles: ['codex', 'claude'].map((cli) => ({
              cli,
              id: cli,
              label: 'Default',
              models: [],
              inherited: {},
              saved: {}
            })),
            primary: 'codex',
            choice: null
          });
        if (key === '/api/chats/chat/diffs') {
          if (req.method() !== 'GET') writes++;
          if (url.searchParams.get('path'))
            return json({
              lines: [
                { op: '-', old: 1, new: null, text: 'const basil = 3;' },
                { op: '+', old: null, new: 1, text: 'const basil = 2;' }
              ]
            });
          const files = multipleFiles ? ['src/reminders.ts', 'src/dates.ts'] : ['src/reminders.ts'];
          return json({
            git: true,
            files: files.map((path) => ({
              path,
              revision: '1',
              status: 'M',
              added: 1,
              removed: 1,
              unstaged: true
            })),
            turns: [{ turnId: 'abc', added: files.length, removed: files.length }],
            total: files.length,
            added: files.length,
            removed: files.length
          });
        }
        if (key.endsWith('/revert')) {
          if (req.method() !== 'GET') writes++;
          return json({ files: [{ path: 'src/reminders.ts', status: 'M' }], revision: '1' });
        }
        if (key === '/api/unfinished') return json([]);
        if (key === '/api/agents/faces') return json([]);
        if (key === '/api/hosts')
          return json({
            aliases: ['greenhouse'],
            permitted: true,
            ssh: true,
            status: 'Online',
            host: remote ? { alias: 'greenhouse', folder: '~/Garden' } : null
          });
        if (key === '/api/watch') return json({ on: false, paused: false, collecting: false });
        if (key === '/api/keepers/events') return route.abort();
        return route.fulfill({ status: 404, json: {} });
      });
      async function load(path = 'chats/chat') {
        await page.goto(origin + path);
        const css = output.find((asset) => asset.fileName.endsWith('.css'));
        assert(css?.type === 'asset');
        await page.addStyleTag({ content: String(css.source) });
        await page.evaluate(async () => {
          const fake = window as unknown as {
            __TAURI_INTERNALS__: {
              metadata: { currentWindow: { label: string } };
              invoke: (
                name: string,
                args: { since: number; grant?: { task?: string } }
              ) => Promise<unknown>;
            };
          };
          fake.__TAURI_INTERNALS__ = {
            metadata: { currentWindow: { label: 'fixture' } },
            invoke: async (name, args) => {
              if (name === 'pty_list') return { tabs: [], shells: ['bash'] };
              if (name === 'pty_create')
                return {
                  ptyId: 't',
                  title: args.grant?.task ?? 'bash',
                  worktreePath: '/Garden',
                  cols: 90,
                  rows: 16,
                  alive: true
                };
              if (name === 'pty_attach') {
                if (args.since) await new Promise((next) => setTimeout(next, 100));
                return {
                  next: 1,
                  exitCode: null,
                  data: args.since ? '' : btoa('Garden\r\n\x1b[32mTests passed\x1b[0m\r\n$ ')
                };
              }
            }
          };
          const entry = '/entry.js';
          await (await import(entry)).start();
        });
      }
      const button = (name: string) => page.getByRole('button', { name, exact: true });
      const box = page.getByRole('dialog').getByRole('combobox');
      async function capture(name: string) {
        if (shots)
          await page.screenshot({ path: shots + '/' + os + '-' + scale + '-' + name + '.png' });
      }
      try {
        for (const path of ['projects', 'projects?id=garden']) {
          await load(path);
          const detail = path.includes('?');
          await page
            .getByRole('heading', { name: detail ? 'Garden' : 'Projects', exact: true })
            .waitFor();
          const sidebar = page.getByRole('group', { name: 'Chats', exact: true });
          await sidebar.getByRole('button', { name: 'Runs', exact: true }).waitFor();
          const folder = sidebar.getByRole('button', { name: /^Plants\b/ });
          await folder.waitFor();
          if ((await folder.getAttribute('aria-expanded')) === 'false') await folder.click();
          await sidebar.getByRole('link', { name: 'Watering reminders' }).waitFor();
          assert.equal(await page.locator('#sidebar a[href^="/projects?"]').count(), 0);
          await capture(detail ? 'project-detail' : 'projects');
          await page.keyboard.press('/');
          assert.equal(
            await page.getByRole('searchbox').evaluate((el) => el === document.activeElement),
            true
          );
        }
        await load();
        const tools = button('Tools');
        await tools.click();
        await page.getByRole('menuitem', { name: /Run tests/ }).waitFor();
        await page.keyboard.press('Escape');
        await button('Search').click();
        await page.getByText('In this chat', { exact: true }).waitFor();
        await page.getByText('Go to', { exact: true }).waitFor();
        const checkNavigation = async () => {
          for (const [q, id] of Object.entries({
            'new chat': 'new',
            'new project': 'new-project',
            'add task': 'add-task',
            projects: '/projects',
            settings: '/settings',
            changes: 'open-diffs',
            diffs: 'open-diffs',
            'project actions': 'project-actions'
          })) {
            await box.fill(q);
            assert.equal(await box.getAttribute('aria-activedescendant'), 'palette-' + id, q);
          }
          assert.equal(runs, 0);
        };
        await checkNavigation();
        await page.keyboard.press('Escape');
        await page.keyboard.press(mod + '+k');
        await box.fill('x');
        await page.keyboard.press('Backspace');
        await button('Chats & projects').waitFor();
        await page.keyboard.press('Backspace');
        await button('Chats & projects').waitFor({ state: 'hidden' });
        await checkNavigation();
        await box.fill('grdn');
        await page.keyboard.press('Enter');
        await page.waitForFunction(
          () => document.body.dataset.destination === '/projects?id=garden'
        );
        await page.keyboard.press(mod + '+j');
        await page.locator('.xterm').waitFor();
        await capture('terminal');
        await page.keyboard.press(mod + '+k');
        await box.fill('checks');
        await page.keyboard.press('Enter');
        await button('bash 1 Output').click();
        await page.locator('.xterm').waitFor();
        await page.keyboard.press(mod + '+Shift+d');
        await page.getByText('src/reminders.ts', { exact: true }).first().waitFor();
        const splitter = page.getByRole('separator', { name: 'Resize changed files' });
        const fileWidth = () =>
          splitter.evaluate((s) => s.parentElement!.getBoundingClientRect().width);
        await splitter.waitFor();
        assert.equal(await page.getByLabel('Filter files').count(), 0);
        const initial = await fileWidth();
        const grip = await splitter.boundingBox();
        assert(grip);
        await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
        await page.mouse.down();
        await page.mouse.move(grip.x + grip.width / 2 + 60, grip.y + grip.height / 2, { steps: 6 });
        await page.mouse.up();
        assert.equal(await fileWidth(), initial + 60);
        await capture('wider-files');
        await splitter.press('ArrowLeft');
        assert.equal(await fileWidth(), initial + 44);
        await splitter.press('Home');
        assert.equal(await fileWidth(), 176);
        await splitter.dblclick();
        assert.equal(await fileWidth(), initial);
        await splitter.press('Shift+ArrowRight');
        await button('Files').click();
        assert.equal(await splitter.count(), 0);
        await button('Files').click();
        assert.equal(await fileWidth(), initial + 48);
        multipleFiles = true;
        await load();
        await splitter.waitFor();
        assert.equal(await fileWidth(), initial + 48);
        await button('Dock on right').click();
        await splitter.waitFor({ state: 'hidden' });
        await button('Files').click();
        await page.getByLabel('Filter files').waitFor();
        assert.equal(await splitter.count(), 0);
        await button('Files').click();
        const resize = button('Resize workbench');
        await resize.focus();
        await page.keyboard.press('ArrowLeft');
        await page.waitForFunction(
          () => document.querySelector('[aria-label=Workbench]')?.clientWidth === 477
        );
        const bounds = await resize.boundingBox();
        assert(bounds);
        await page.mouse.move(bounds.x + 4, bounds.y + 20);
        await page.mouse.down();
        await page.mouse.move(bounds.x + 28, bounds.y + 20);
        await page.mouse.up();
        await page.waitForFunction(
          () => document.querySelector('[aria-label=Workbench]')?.clientWidth === 453
        );
        // Widen the right dock after using the narrow file picker. Restore the saved
        // file width, then check that the inner divider leaves the outer one alone.
        await page.setViewportSize({ width: 1920, height: 1080 });
        // The resize observer schedules the new workbench bounds for the next paint.
        await page.evaluate(
          () =>
            new Promise<void>((resolve) =>
              requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
            )
        );
        const outer = await resize.boundingBox();
        assert(outer);
        await page.mouse.move(outer.x + 4, outer.y + 20);
        await page.mouse.down();
        await page.mouse.move(outer.x - 396, outer.y + 20);
        await page.mouse.up();
        await splitter.waitFor();
        assert.equal(await fileWidth(), initial + 48);
        await splitter.press('ArrowRight');
        assert.equal(await fileWidth(), initial + 64);
        assert.equal(
          await page.locator('[aria-label=Workbench]').evaluate((el) => el.clientWidth),
          853
        );
        await capture('right-files');
        await resize.dblclick();
        await splitter.waitFor({ state: 'hidden' });
        const rail = page.getByRole('separator', { name: 'Resize the sidebar' });
        await rail.press('ArrowRight');
        assert.equal(await rail.getAttribute('aria-valuenow'), '372');
        await rail.dblclick();
        assert.equal(await rail.getAttribute('aria-valuenow'), '356');
        for (const width of [1280, 1920]) {
          await page.setViewportSize({
            width: Math.round(width / scale),
            height: Math.round((width === 1280 ? 800 : 1080) / scale)
          });
          for (const mode of ['light', 'dark']) {
            await page.evaluate(
              (theme) => document.documentElement.classList.toggle('dark', theme === 'dark'),
              mode
            );
            await page.evaluate(
              () =>
                new Promise<void>((done) =>
                  requestAnimationFrame(() => requestAnimationFrame(() => done()))
                )
            );
            await capture('diff-' + width + '-' + mode);
            const contrasts = await page.evaluate(() => {
              const paint = document.createElement('canvas').getContext('2d')!;
              function luminance() {
                const [r, g, b] = paint.getImageData(0, 0, 1, 1).data.slice(0, 3);
                const linear = (v: number) =>
                  v <= 10 ? v / 3294.6 : ((v / 255 + 0.055) / 1.055) ** 2.4;
                return 0.05 + linear(r) * 0.2126 + linear(g) * 0.7152 + linear(b) * 0.0722;
              }
              const fill = (color: string) => {
                paint.fillStyle = color;
                paint.fillRect(0, 0, 1, 1);
              };
              return [
                ...document.querySelectorAll<HTMLElement>(
                  '.cell .sign,.cell button.number,.cell .hljs-keyword,.cell .hljs-number'
                )
              ].map((item) => {
                const stack: string[] = [];
                for (let el: HTMLElement | null = item; el; el = el.parentElement) {
                  stack.unshift(getComputedStyle(el).backgroundColor);
                }
                fill('white');
                stack.forEach(fill);
                const background = luminance();
                fill(getComputedStyle(item).color);
                const ratio = luminance() / background;
                return Math.max(ratio, 1 / ratio);
              });
            });
            assert(contrasts.length >= 6 && Math.min(...contrasts) >= 4.5, mode + ' ' + contrasts);
            const overflow = await page.evaluate(() =>
              [
                ...document.querySelectorAll<HTMLElement>(
                  '#screen,.bench-frame,.chat-header,[aria-label=Workbench],[aria-label="Workbench panels"],[aria-label="Project chat"],.change-summary'
                )
              ]
                .filter((e) => e.scrollWidth > e.clientWidth + 1)
                .map((e) => e.getAttribute('aria-label') || e.className)
            );
            assert.deepEqual(overflow, []);
          }
        }
        await page.setViewportSize({ width: 1280, height: 800 });
        await page.keyboard.press(mod + '+k');
        await page.keyboard.press('ArrowDown');
        await page.keyboard.press('ArrowUp');
        assert.equal(await box.getAttribute('aria-activedescendant'), 'palette-toggle-terminal');
        await box.fill('run tests');
        await page.keyboard.press('Enter');
        await button('Run tests 1').waitFor();
        assert.equal(runs, 1);
        await page.keyboard.press(mod + '+k');
        await box.fill('cmpct');
        await page.keyboard.press('Enter');
        await page.locator('[data-density=compact]').waitFor();
        await page.keyboard.press(mod + '+Shift+p');
        await page
          .getByText('Open a file from chat or start a project preview to see it here.')
          .waitFor();
        await page.keyboard.press(mod + '+k');
        await box.fill('revert');
        await page.getByText('Revert last turn').waitFor();
        await page.keyboard.press('Enter');
        await button('Revert turn').waitFor();
        assert.equal(writes, 0);
        await page.keyboard.press('Escape');
        await button('Revert turn').waitFor({ state: 'hidden' });
        await page.keyboard.press(mod + '+k');
        await box.waitFor();
        await capture('palette');
        await page.keyboard.press('Escape');
        await box.waitFor({ state: 'hidden' });
        await load();
        await button('Dock at bottom').waitFor();
        remote = true;
        await load();
        await page.getByText(/Uses this host’s login/).waitFor();
        await tools.click();
        await page.getByRole('menuitem', { name: /Project actions/ }).waitFor();
        assert.equal(await page.getByRole('menuitem', { name: /Run tests/ }).count(), 0);
        await page.keyboard.press('Escape');
        assert.equal(
          await page
            .getByText(/Start work session/)
            .first()
            .isVisible(),
          false
        );
        await page.keyboard.press(mod + '+k');
        await box.fill('greenhouse');
        await page.getByRole('option', { name: 'greenhouse Remote host', exact: true }).waitFor();
        await page.keyboard.press('Escape');
        await page.keyboard.press(mod + '+Shift+p');
        assert.equal(
          await page
            .getByText('Open a file from chat or start a project preview to see it here.')
            .isVisible(),
          false
        );
        remote = false;
        project = false;
        await load();
        await page.getByText('Show me the difference in my reminder schedule.').waitFor();
        assert.equal(await page.locator('[aria-label=Workbench]').count(), 0);
        if (mac) {
          // Temporary identities belong to the run, even with no agent library available.
          const art = { id: 'standin-designer', name: 'Art', icon: 'portrait:guest-24' };
          const worker = {
            ...row,
            agentId: art.id,
            context: 'handoff:parent',
            count: 2,
            private: false
          };
          const parent = { ...row, id: 'parent', title: 'Garden team' };
          const stages = [
            { name: 'Write the brief', agent: 'Mira', icon: 'portrait:pm', child: 'brief' },
            { name: 'Design reminder cards', agent: art.name, icon: art.icon, child: 'chat' },
            { name: 'Implement the cards', agent: 'Byte', icon: 'portrait:builder', child: 'build' }
          ].map(({ child, ...step }, i) => ({
            ...step,
            children: [child],
            attempts: [
              {
                child,
                taskId: ['brief', 'cards', 'build'][i],
                attempt: 1,
                agent: step.agent,
                status: i === 2 ? 'running' : 'completed'
              }
            ]
          }));
          const run = {
            id: 'design',
            parent: 'parent',
            title: 'Garden team',
            folder: 'plants',
            idx: 2,
            runstate: 'running',
            status: 'running',
            started: Date.now(),
            stages
          };
          await page.route('**/api/agents?sidebar*', (r) =>
            r.fulfill({ json: { runs: [run], summaries: [], waiting: [] } })
          );
          await page.route('**/agent-portraits.png', (r) =>
            r.fulfill({ path: root + 'static/agent-portraits.png' })
          );
          await page.route('**/stand-ins.png', (r) =>
            r.fulfill({ path: root + 'static/stand-ins.png' })
          );
          await page.route('**/api/chats', (r) =>
            r.fulfill({
              json: {
                chats: [
                  worker,
                  parent,
                  ...['brief', 'build'].map((id) => ({ ...row, id, context: 'handoff:parent' }))
                ],
                active: {}
              }
            })
          );
          await page.route('**/api/chats/chat', (r) =>
            r.fulfill({
              json: {
                chat: worker,
                messages: [
                  {
                    id: 'q',
                    role: 'you',
                    text: '',
                    trail: {
                      handoff: {
                        direction: 'incoming',
                        runId: 'design',
                        taskId: 'cards',
                        stageId: 'plan',
                        stageName: 'Design reminder cards',
                        attempt: 1,
                        toAgent: art,
                        goal: 'Choose a layout that works in bright sunlight.'
                      }
                    }
                  },
                  {
                    id: 'a',
                    role: 'uuli',
                    text: 'I recommend a high-contrast card for every plant.'
                  }
                ]
              }
            })
          );
          await load();
          const heading = page.locator('.chat-header h1');
          await heading.getByText('Art', { exact: true }).waitFor();
          const reply = page.getByRole('article', { name: "Art's answer" });
          await reply.getByText('Art', { exact: true }).waitFor();
          await page.getByRole('textbox', { name: 'Message Art' }).waitFor();
          assert.equal(await heading.locator('.gallery').count(), 1);
          assert.equal(await reply.locator('.gallery').count(), 1);
          assert.equal(await button('Edit Art').count(), 0);
          assert.doesNotMatch(await heading.innerText(), /unavailable|Loading agent/);
          await page.getByRole('link', { name: 'Back to team chat' }).waitFor();
          await capture('temporary-worker');
          worker.private = true;
          await load();
          await page.getByRole('article', { name: "Uuli's answer" }).waitFor();
          assert.doesNotMatch(await heading.innerText(), /Art|unavailable|Loading agent/);
          assert.equal(await reply.count(), 0);
        }
        assert.deepEqual(errors, []);
        console.log(os + ' ' + scale + ' passed');
      } catch (err) {
        await capture('failure');
        console.error((await page.locator('body').innerText()).slice(-1200));
        throw err;
      } finally {
        await page.close();
      }
    }
} finally {
  await browser.close();
}
