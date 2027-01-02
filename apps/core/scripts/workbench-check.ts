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
    export {permits} from '#lib/permits/permits.svelte.ts'
    import {loadChats} from '#lib/chats/store.svelte.ts'
    export {moveChats} from '#lib/chats/folders.svelte.ts'
    import {page} from '$app/state'
    export function switchChat(id){
       page.shallow=null;page.params={id}
       page.url=new URL('/chats/'+id,location.href)
    }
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
  'router.svelte.js': `
    export const page=$state({params:location.pathname === '/projects' ? {} : {id:'chat'},url:new URL(location.href),state:{}})
    export const afterNavigate=()=>{}
    export const beforeNavigate=()=>{}
    export const goto=async path=>{
      document.body.dataset.destination=path
      if(path==='/chats/worker'||path==='/chats/chat'||path==='/chats/herbs'){
        document.body.dataset.focusChat=path.split('/')[2]
        page.shallow=null
        page.params={id:path.split('/')[2]}
        page.url=new URL(path,location.href)
      }
    }
    export const replaceState=async(url)=>{const target=new URL(url,location.href);page.shallow={url:target,params:{id:target.pathname.split('/')[2]}};document.body.dataset.focusChat=page.shallow.params.id}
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
      '$app/state': root + 'router.svelte.js',
      '$app/navigation': root + 'router.svelte.js'
    }
  },
  plugins: [
    {
      name: 'simulate-pane-error',
      enforce: 'pre',
      transform(code, id) {
        if (!id.endsWith('/ChatWindow.svelte') && !id.endsWith('/PreviewPanel.svelte')) return;
        const pane = id.endsWith('/ChatWindow.svelte') ? 'chat' : 'preview';
        return code.replace(
          '<script lang="ts">',
          `<script lang="ts">
          if (document.body.dataset.fail === '${pane}') {
            delete document.body.dataset.fail;
            throw new Error('Simulated render failure');
          }`
        );
      }
    },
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
        console.error('Last screen', lastScreen, e.message, e.stack);
      });
      const row = {
        id: 'chat',
        title: 'Watering reminders',
        folder_id: 'plants',
        updated_at: '2026-01-15T09:30:00.000Z',
        project: 'garden',
        context: null
      };
      const other = { ...row, id: 'herbs', title: 'Kitchen herbs' };
      const run = { ...row, id: 'worker', title: 'Check soil', context: 'handoff:chat' };
      const archived = { ...row, id: 'past', title: 'Old plan', archived_at: row.updated_at };
      const madeFolders: { id: string; name: string; parent_id: string | null }[] = [];
      const madeChats: (typeof row)[] = [];
      let receipts = false;
      const attempts = new Map<string, number>();
      const delivered = new Set<string>();
      let manyFolders = false;
      let refuseChat = false;
      let twoChats = false;
      let movedAuto = false;
      let privateHerbs = false;
      let reviewing = false;
      const commitFiles = [
        'src/reminders.ts',
        'src/dates.ts',
        'src/watering.ts',
        'src/plants.ts',
        'src/soil.ts',
        'src/weather.ts'
      ];
      const commits: unknown[] = [];
      let project = true;
      let multipleFiles = false;
      let remote = false;
      let liveApp = false;
      let previewAction: { id: string; expires: number; action: 'open' | 'close' } | undefined;
      let previewRequests = 0;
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
        // The fixture injects approvals directly. Keep the event stream idle between them.
        if (key === '/api/events' && req.method() === 'POST') return route.fulfill({ status: 204 });
        if (key === '/api/events')
          return route.fulfill({ contentType: 'text/event-stream', body: 'retry: 60000\n\n' });
        if (key.startsWith('/api/permits/card-')) {
          assert.equal(req.postDataJSON().allow, true);
          return json({ ok: true });
        }
        if (key === '/api/find') {
          const q = url.searchParams.get('q');
          const filter = url.searchParams.get('filter');
          if (q !== 'watering') return json({ q, groups: [] });
          if (filter === 'messages')
            return json({
              q,
              chats: [{ id: 'chat', snippet: 'Try watering the herbs early.' }],
              groups: [
                {
                  kind: 'message',
                  hits: [{ id: 'msg', kind: 'message', title: 'Watering schedule' }]
                }
              ]
            });
          if (filter === 'tasks')
            return json({
              q,
              groups: [
                {
                  kind: 'item',
                  hits: [
                    {
                      id: 'check',
                      kind: 'item',
                      title: 'Check watering timer',
                      href: '/list#item=check'
                    }
                  ]
                }
              ]
            });
          return json({ q, groups: [] });
        }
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
        if (key === '/api/chats/chat/preview') {
          const { target, check } = req.postDataJSON();
          assert.equal(target.token, 'app-launch');
          if (!check) previewRequests++;
          return json({
            url: 'http://127.0.0.1:3201' + (target.path || '/'),
            ticket: 'preview-ticket'
          });
        }
        if (key === '/api/chats/folders' && req.method() === 'POST') {
          const { name, parent } = req.postDataJSON();
          const folder = { id: 'folder-' + madeFolders.length, name, parent_id: parent };
          madeFolders.push(folder);
          return json({ folder });
        }
        if (key === '/api/chats/bulk' && req.postDataJSON().action === 'move') {
          const { folder, apply } = req.postDataJSON();
          row.folder_id = folder;
          movedAuto = apply?.choice?.mode === 'auto';
          return json({ ok: true, chats: 1 });
        }
        if (key === '/api/chats' && req.method() === 'POST') {
          if (refuseChat) return route.fulfill({ status: 400, json: { message: 'Try again.' } });
          const chat = {
            ...row,
            id: 'new-' + madeChats.length,
            title: 'New chat',
            folder_id: req.postDataJSON().folder
          };
          madeChats.push(chat);
          return json({ chat });
        }
        // Coordination polls the same path as the transcript with PATCH.
        if (req.method() === 'PATCH' && /^\/api\/chats\/[^/]+$/.test(key))
          return route.fulfill({ status: 404, json: {} });
        const made = madeChats.find((chat) => key === '/api/chats/' + chat.id);
        if (made) return json({ chat: made, messages: [] });
        if (key === '/api/chats')
          return json({
            chats: twoChats
              ? [
                  row,
                  privateHerbs
                    ? { ...other, private: true, title: 'Private chat', unreadReply: 'a' }
                    : other,
                  run,
                  ...madeChats,
                  archived
                ]
              : [row],
            active: {},
            links: {},
            rows: {},
            previewRequests: previewAction
              ? [
                  {
                    ...previewAction,
                    chat: 'chat',
                    session: 'app-session',
                    token: 'app-launch',
                    port: 3201
                  }
                ]
              : [],
            servers: liveApp
              ? [
                  {
                    chat: 'chat',
                    session: 'app-session',
                    configuration: 'Garden',
                    token: 'app-launch',
                    port: 3201,
                    ready: true
                  }
                ]
              : []
          });
        if (key === '/api/chats/folders')
          return json({
            folders: [
              {
                id: 'plants',
                name: 'Plants',
                position: 0,
                parent_id: null,
                created_at: row.updated_at
              },
              ...madeFolders,
              ...(twoChats
                ? [
                    { id: 'indoor', name: 'Indoor', parent_id: 'plants' },
                    { id: 'pots', name: 'Herbs', parent_id: 'indoor' },
                    { id: 'outdoor', name: 'Outdoor', parent_id: 'plants' },
                    { id: 'beds', name: 'Herbs', parent_id: 'outdoor' }
                  ].map((f, position) => ({ ...f, position, created_at: row.updated_at }))
                : []),
              ...(manyFolders
                ? Array.from({ length: 80 }, (_, i) => ({
                    id: 'bed-' + i,
                    name: 'Raised bed ' + (i + 1),
                    parent_id: 'outdoor',
                    position: i + 10,
                    created_at: row.updated_at
                  }))
                : [])
            ]
          });
        if (receipts && key.startsWith('/api/chats/chat/media/screen-')) {
          if (req.method() === 'POST') {
            const count = (attempts.get(key) ?? 0) + 1;
            attempts.set(key, count);
            if (key.endsWith('-0') && count === 1) return route.abort();
            if (key.endsWith('-1') && count <= 4) return route.fulfill({ status: 503 });
            if (req.headers()['x-uuli-image'] === 'rendered') delivered.add(key);
            return route.fulfill({ status: 204 });
          }
          return route.fulfill({
            contentType: 'image/png',
            path: root + 'static/agent-portraits.png'
          });
        }
        if (key === '/api/chats/chat/media/upload-q-0')
          return route.fulfill({
            contentType: 'image/png',
            path: root + 'static/agent-portraits.png'
          });
        if (key === '/api/chats/worker')
          return json({
            chat: run,
            messages: [{ id: 'note', role: 'uuli', text: 'The soil is damp today.' }]
          });
        if (key === '/api/chats/worker/work')
          return json({ session: null, offers: [], actions: [] });
        if (key === '/api/chats/chat' || key === '/api/chats/herbs')
          return json({
            chat: key.endsWith('/herbs') ? other : row,
            messages: [
              liveApp
                ? {
                    id: 'q',
                    role: 'you',
                    text: 'Use [#Image 1] for the garden avatars.',
                    attachedImages: [
                      { id: 'upload-q-0', mime: 'image/png', alt: 'Attached image 1' }
                    ]
                  }
                : { id: 'q', role: 'you', text: 'Show me the difference in my reminder schedule.' },
              {
                id: 'a',
                role: 'uuli',
                trail: receipts
                  ? {
                      steps: [],
                      images: Array.from({ length: 7 }, (_, i) => ({
                        id: 'screen-' + i,
                        mime: 'image/png',
                        delivery: delivered.has('/api/chats/chat/media/screen-' + i)
                          ? 'rendered'
                          : 'pending'
                      }))
                    }
                  : undefined,
                text: liveApp
                  ? '[Open Garden](http://localhost:3201/plants)'
                  : twoChats && key.endsWith('/herbs')
                    ? 'Basil needs water. '.repeat(80) + 'b'.repeat(150)
                    : 'Basil now gets a reminder every two days. The other reminders are unchanged.'
              }
            ]
          });
        if (key === '/api/chats/chat/work' || key === '/api/chats/herbs/work') {
          if (req.method() === 'POST') {
            const body = req.postDataJSON();
            if (body.commit) commits.push({ key, ...body });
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
            session:
              reviewing && key === '/api/chats/chat/work'
                ? {
                    id: 'reminders',
                    folder: '/Garden',
                    branch: 'uuli/watering-reminders-589ae79c86d4',
                    ends: new Date(Date.now() + 3600000).toISOString(),
                    checks: [],
                    review: 'v1',
                    files: commitFiles,
                    excluded: 0,
                    exclusions: []
                  }
                : null,
            offers: [],
            project: project ? { path: '/Garden', shown: 'Garden' } : null
          });
        }
        if (key === '/api/projects/config') return json({ state: 'none' });
        if (key === '/api/projects')
          return json({
            projects: [{ id: 'garden', name: 'Garden', path: '~/Garden', code: true }],
            chats: project ? (twoChats ? [row, other] : [row]) : [],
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
            choice: twoChats || movedAuto ? { profile: 'codex', mode: 'auto' } : null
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
          const files = reviewing
            ? commitFiles
            : multipleFiles
              ? ['src/reminders.ts', 'src/dates.ts']
              : ['src/reminders.ts'];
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
            turns: [
              {
                turnId: 'abc',
                filesChanged: files.length,
                added: files.length,
                removed: files.length
              }
            ],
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
                args: {
                  id: string;
                  ticket?: string;
                  cutout?: number[];
                  bounds?: number[];
                  html?: string;
                  since: number;
                  grant?: { task?: string };
                }
              ) => Promise<unknown>;
            };
          };
          let nextTerminal = 0;
          fake.__TAURI_INTERNALS__ = {
            metadata: { currentWindow: { label: 'fixture' } },
            invoke: async (name, args) => {
              if (name === 'artifact') {
                if (args.html || (args.ticket && args.ticket !== 'preview-ticket'))
                  throw Error('Unexpected preview');
                if (args.ticket) document.body.dataset.previewId = args.id;
                if (args.id === document.body.dataset.previewId) {
                  document.body.dataset.previewBounds = JSON.stringify(args.bounds);
                  document.body.dataset.previewCutout = JSON.stringify(args.cutout ?? null);
                }
                return [2, null];
              }
              if (name === 'pty_list') return { tabs: [], shells: ['bash'] };
              if (name === 'pty_create')
                return {
                  ptyId: 't' + ++nextTerminal,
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
      let lastScreen = 'start';
      async function capture(name: string) {
        lastScreen = name;
        if (shots)
          await page.screenshot({ path: shots + '/' + os + '-' + scale + '-' + name + '.png' });
      }
      try {
        if (mac) {
          receipts = true;
          await load();
          const notice = page.getByText(/couldn’t send the display status/);
          await notice.waitFor({ timeout: 15000 });
          await notice.scrollIntoViewIfNeeded();
          await capture('receipt-retry');
          assert.equal(delivered.size, 6);
          assert.equal(attempts.get('/api/chats/chat/media/screen-0'), 2);
          await Promise.all([
            page.waitForResponse((r) => r.url().endsWith('/screen-1') && r.status() === 204),
            load()
          ]);
          assert.equal(delivered.size, 7);
          assert.equal(await notice.count(), 0);
          assert.deepEqual(errors, []);
          console.log('Seven image receipts passed');
          receipts = false;
        }
        if (process.env.WORKBENCH_RECEIPTS_ONLY) continue;
        for (const path of ['projects', 'projects?id=garden']) {
          await load(path);
          const detail = path.includes('?');
          await page
            .getByRole('heading', { name: detail ? 'Garden' : 'Projects', exact: true })
            .waitFor();
          const sidebar = page.getByRole('group', { name: 'Chats', exact: true });
          await sidebar.getByRole('button', { name: 'Focus', exact: true }).waitFor();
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
        if (mac) {
          // Applying only the mode must update the open composer without a project or reload.
          project = false;
          row.folder_id = '';
          await load();
          const composer = page.locator('.chat-composer');
          await composer.getByText(/Codex/).first().waitFor();
          const auto = composer.getByText('🚀 Auto', { exact: true });
          assert.equal(await auto.count(), 0);
          await page.evaluate(async () => {
            const entry = '/entry.js';
            await (
              await import(entry)
            ).moveChats(['chat'], 'plants', {
              choice: { profile: 'codex', mode: 'auto' }
            });
          });
          await auto.waitFor();
          movedAuto = false;
          project = true;
          twoChats = true;
          reviewing = true;
          await page.setViewportSize({ width: 1920, height: 1080 });
          await load();
          await button('Terminal').waitFor();
          const input = page.locator('.chat-composer textarea:visible').first();
          await page
            .locator('.chat-composer')
            .getByText('🚀 Auto', { exact: true })
            .first()
            .waitFor();
          await button('Workspace options').click();
          await button('Switch project…').click();
          const picker = page.getByRole('dialog', { name: 'Choose a project' });
          await picker.waitFor();
          await picker.getByRole('button', { name: 'Close', exact: true }).click();
          await input.fill('Check the basil');
          await button('Multi Chat').click();
          await button('6 chats').waitFor();
          assert.equal(await input.inputValue(), 'Check the basil');
          const slots = page.locator('.board > .tile:visible');
          assert.equal(await slots.count(), 6);
          const tile = slots.nth(1);
          const choose = tile.getByRole('button', { name: 'Choose chat' });
          await choose.locator('svg').waitFor();
          await choose.click();
          const search = tile.getByLabel('Search chats');
          await search.waitFor();
          assert(await search.evaluate((el) => el === document.activeElement));
          const results = tile.getByRole('button').filter({ hasText: /\S/ });
          assert.equal(await results.count(), 2);
          await capture('choose-chat');
          await search.fill('plants');
          assert.equal(await results.count(), 2);
          await search.fill('Check soil');
          await tile.getByText('No matches').waitFor();
          await search.press('Escape');
          await choose.waitFor();
          const list = page.locator('#sidebar');
          // Focus must leave the selected chat, its draft and all six positions intact.
          await page.evaluate(async () => {
            const entry = '/entry.js';
            (await import(entry)).permits.asks = ['herbs', 'chat'].map((chat) => ({
              id: 'review-' + chat,
              code: 'fixture',
              chat,
              where: 'A chat',
              server: 'Uuli',
              tool: 'local',
              fields: [],
              once: true,
              created: Date.now()
            }));
          });
          await list.getByRole('button', { name: /^Focus/ }).click();
          const plantsGroup = list.getByRole('heading', { name: 'Plants', exact: true });
          await plantsGroup.waitFor();
          assert.equal(await plantsGroup.locator('..').getByRole('link').count(), 2);
          const savedGrid = await page.evaluate(() => localStorage.getItem('uuli.multi-chat.v1'));
          await list.locator('a[href="/chats/herbs"]:visible').first().click();
          await page.waitForFunction(() => document.body.dataset.focusChat === 'herbs');
          assert.equal(await slots.count(), 0);
          await page.getByRole('button', { name: 'Allow once', exact: true }).waitFor();
          await page.waitForFunction(async () => {
            const entry = '/entry.js';
            return (await import(entry)).permits.shownIn === 'herbs';
          });
          await page
            .locator('a[href="/chats/herbs"]')
            .filter({ hasText: 'Open chat' })
            .first()
            .waitFor({ state: 'hidden' });
          await page.getByRole('button', { name: 'Terminal', exact: true }).waitFor();
          assert.equal(await page.getByRole('button', { name: /View · / }).count(), 0);
          await capture('focus-expanded');
          // The fixture has no SvelteKit router for ordinary single-chat links.
          await page.evaluate(async () => {
            const entry = '/entry.js';
            const { switchChat } = await import(entry);
            window.addEventListener(
              'click',
              (event) => {
                if (
                  !event.defaultPrevented &&
                  event.target instanceof Element &&
                  event.target.closest('a[href="/chats/chat"]')
                ) {
                  event.preventDefault();
                  switchChat('chat');
                }
              },
              { once: true }
            );
          });
          await list.locator('a[href="/chats/chat"]:visible').first().click();
          await page.getByRole('button', { name: 'Multi Chat', exact: true }).waitFor();
          await list.locator('a[aria-current=page][href="/chats/chat"]').first().waitFor();
          assert.equal(await slots.count(), 0);
          assert.equal(
            await page.evaluate(() => localStorage.getItem('uuli.multi-chat.v1')),
            savedGrid
          );
          assert.equal(await button('Restore grid').count(), 0);
          await button('Multi Chat').click();
          assert.equal(await slots.count(), 6);
          assert.equal(await input.inputValue(), 'Check the basil');
          await capture('focus-restored');
          await page.evaluate(async () => {
            const entry = '/entry.js';
            (await import(entry)).permits.asks = [];
          });
          await list.getByRole('button', { name: 'Chats', exact: true }).click();
          const plants = list.getByRole('button', { name: /^Plants\b/ });
          if ((await plants.getAttribute('aria-expanded')) === 'false') await plants.click();
          const drawerTarget = slots.nth(4);
          const herbLink = list.getByRole('link', { name: /Kitchen herbs/ });
          await drawerTarget.click({ position: { x: 32, y: 32 } });
          await drawerTarget.getByText('Pick a chat from the sidebar').waitFor();
          await page.keyboard.press('Escape');
          await drawerTarget.getByText('Drop a chat here').waitFor();
          await drawerTarget.click({ position: { x: 32, y: 32 } });
          await capture('drawer-target');
          await page.evaluate(() => {
            document.body.dataset.fail = 'chat';
          });
          await herbLink.click();
          await drawerTarget.getByRole('button', { name: 'Retry chat' }).waitFor();
          assert.equal(await input.inputValue(), 'Check the basil');
          await drawerTarget.getByRole('button', { name: 'Retry chat' }).click();
          await drawerTarget.locator('.chat-composer textarea:visible').first().waitFor();
          await page.waitForFunction(() => document.body.dataset.focusChat === 'herbs');
          assert.equal(await input.inputValue(), 'Check the basil');
          await slots
            .nth(5)
            .getByRole('button', { name: 'Open a chat from the sidebar here' })
            .press('Enter');
          await herbLink.click();
          await slots.nth(5).getByRole('button', { name: 'Remove from grid' }).click();
          await drawerTarget.getByRole('button', { name: 'Remove from grid' }).click();
          await page.waitForFunction(() => document.body.dataset.focusChat === 'chat');
          assert.equal(await input.inputValue(), 'Check the basil');
          await page.evaluate(() => {
            const original = DataTransfer.prototype.setDragImage;
            DataTransfer.prototype.setDragImage = function (card, x, y) {
              if (
                card instanceof HTMLElement &&
                card.hasAttribute('data-chat-drag-card') &&
                card.offsetWidth &&
                card.offsetHeight
              )
                document.body.dataset.dragTitle = card.textContent?.trim();
              original.call(this, card, x, y);
            };
          });
          const drag = async (chat: string, pos: number) => {
            await list.locator('.chat-row').filter({ hasText: chat }).dragTo(slots.nth(pos));
            await slots.nth(pos).getByTitle('Rename chat').waitFor();
            assert.equal(await page.locator('body').getAttribute('data-drag-title'), chat);
            assert.equal(await page.locator('[data-chat-drag-card]').count(), 0);
          };
          await drag('Watering reminders', 1);
          await slots.nth(1).getByRole('button', { name: 'View · Changes' }).waitFor();
          // Force the same rounded clip as the macOS webview even in headless browsers.
          await tile.evaluate((el) => ((el as HTMLElement).style.clipPath = 'inset(0 round 12px)'));
          const subject = tile.getByLabel('Commit message', { exact: true });
          await subject.fill('Adjust watering schedule');
          const review = tile.getByRole('button', { name: 'Commit 6 files locally' });
          await review.click();
          const confirmation = page.getByRole('alertdialog', { name: /Commit 6 files/ });
          const cancel = confirmation.getByRole('button', { name: 'Cancel' });
          await cancel.waitFor();
          await capture('multi-commit');
          // Check actual hit targets. A clipped button still has a valid bounding box.
          await cancel.click({ trial: true });
          await page.keyboard.press('Escape');
          await confirmation.waitFor({ state: 'detached' });
          assert.equal(await subject.inputValue(), 'Adjust watering schedule');
          assert.equal(commits.length, 0);
          await review.click();
          await confirmation.getByRole('button', { name: 'Commit 6 files locally' }).click();
          await confirmation.waitFor({ state: 'detached' });
          assert.deepEqual(commits, [
            {
              key: '/api/chats/chat/work',
              session: 'reminders',
              review: 'v1',
              files: commitFiles,
              commit: 'Adjust watering schedule'
            }
          ]);
          assert.equal(await subject.inputValue(), '');
          await tile.getByRole('button', { name: 'Discard', exact: true }).click();
          const dialog = page.getByRole('alertdialog');
          await dialog.getByRole('button', { name: 'Cancel' }).click();
          await dialog.waitFor({ state: 'detached' });
          await tile.getByLabel('Compare changes').click();
          await page.getByRole('option', { name: /Turn 1/ }).click();
          await tile.getByRole('button', { name: 'Revert to before this turn' }).click();
          await dialog.getByRole('button', { name: 'Cancel' }).click();
          await dialog.waitFor({ state: 'detached' });
          assert.equal(writes, 0);
          await tile.evaluate((el) => (el as HTMLElement).style.removeProperty('clip-path'));
          await drag('Kitchen herbs', 2);
          const second = slots.nth(2).locator('.chat-composer textarea:visible').first();
          await second.fill('Different question');
          const checkWidth = async () => {
            const long = slots.filter({ hasText: 'Kitchen herbs' }).first();
            await long.locator('[data-prompt-controls]').waitFor();
            const mode = long
              .locator('.chat-composer')
              .getByText('🚀 Auto', { exact: true })
              .first();
            assert(await mode.evaluate((el) => el.scrollWidth <= el.clientWidth));
            const widths = await long
              .locator('.chat-lines,.chat-composer')
              .evaluateAll((elements) => elements.map((el) => el.scrollWidth - el.clientWidth));
            assert.deepEqual(widths, [0, 0]);
            assert(
              await long.locator('[data-prompt-controls]').evaluate((el) => {
                const bounds = el.closest('.chat-lines')!.getBoundingClientRect(),
                  nav = el.getBoundingClientRect();
                return nav.left >= bounds.left && nav.right <= bounds.right;
              })
            );
          };
          await checkWidth();
          await page.waitForFunction(() => document.body.dataset.focusChat === 'herbs');
          assert.equal(await input.inputValue(), 'Check the basil');
          await slots.nth(1).getByRole('button', { name: 'View · Changes' }).click();
          await page
            .getByRole('dialog', { name: /View/ })
            .getByRole('button', { name: 'Chat', exact: true })
            .click();
          const twin = slots.nth(1).locator('.chat-composer textarea:visible').first();
          assert.equal(await twin.inputValue(), 'Check the basil');
          await twin.click();
          await page.waitForFunction(() => document.body.dataset.focusChat === 'chat');
          await twin.press('ControlOrMeta+a');
          await twin.pressSequentially('Shared draft');
          assert.equal(await input.inputValue(), 'Shared draft');
          // Open in one pane and ask to close it from the same chat's other pane.
          const approve = async (
            action: 'open' | 'close',
            pos: number,
            request = 'multi-' + action
          ) => {
            await page.evaluate(
              async ({ action, request }) => {
                const entry = '/entry.js';
                (await import(entry)).permits.asks = [
                  {
                    id: 'card-' + action,
                    code: 'fixture',
                    chat: 'chat',
                    where: 'A chat',
                    server: 'Uuli',
                    tool: 'local',
                    fields: [],
                    once: true,
                    created: Date.now(),
                    local: {
                      preview: action + '-preview',
                      previewRequest: request,
                      title: action + ' app preview',
                      detail: 'Local preview'
                    }
                  }
                ];
              },
              { action, request }
            );
            await slots.nth(pos).getByRole('button', { name: 'Allow once', exact: true }).click();
          };
          liveApp = true;
          await approve('open', 1);
          await input.click();
          await page.evaluate(() => {
            document.body.dataset.fail = 'preview';
          });
          previewAction = { action: 'open', id: 'multi-open', expires: Date.now() + 30000 };
          await page.evaluate(() => window.dispatchEvent(new Event('focus')));
          const twinApp = slots.nth(1).getByRole('region', { name: 'App preview' });
          await slots.nth(1).getByRole('button', { name: 'Retry preview' }).click();
          await twinApp.getByRole('img', { name: 'Live' }).waitFor();
          assert.equal(await slots.count(), 6);
          // Mac WebKit delivers the mouse down to its child, outside the parent DOM.
          const previewId = await page.locator('body').getAttribute('data-preview-id');
          assert(previewId);
          // This menu lands between all nine sampled hit points on a wide card.
          await page.setViewportSize({ width: 2160, height: 1820 });
          await button('4 chats').click();
          const viewButton = tile.getByRole('button', { name: 'View · Preview' });
          await viewButton.click();
          const viewOptions = page.getByRole('dialog', { name: /View · Preview/ });
          const terminal = viewOptions.getByRole('button', { name: 'Terminal', exact: true });
          await terminal.waitFor();
          await page.waitForFunction(
            () => document.body.dataset.previewCutout !== 'null',
            undefined,
            { timeout: 2000 }
          );
          const placement = await page.evaluate(() => ({
            cutout: JSON.parse(document.body.dataset.previewCutout!),
            bounds: JSON.parse(document.body.dataset.previewBounds!)
          }));
          const menu = await viewOptions.boundingBox();
          assert(menu);
          const [left, top, w, h] = placement.cutout;
          const [x, y, width, height] = placement.bounds.slice(5, 9);
          assert(width > 800 && height > 600);
          assert(menu.y < y && menu.y + menu.height > y);
          assert(menu.x > x + width / 2 && menu.x + menu.width < x + width - 24);
          assert(
            left <= menu.x &&
              left + w >= menu.x + menu.width &&
              top <= y &&
              top + h >= menu.y + menu.height
          );
          await terminal.click({ trial: true });
          await capture('preview-menu');
          await page.keyboard.press('Escape');
          await page.waitForFunction(() => document.body.dataset.previewCutout === 'null');
          assert.equal(await page.locator('body').getAttribute('data-preview-id'), previewId);
          assert.equal(previewRequests, 1);
          await button('6 chats').click();
          await page.setViewportSize({ width: 1920, height: 1080 });
          const previewClick = (id: string) =>
            page.evaluate((detail) => {
              window.dispatchEvent(new CustomEvent('uuli-preview-activate', { detail }));
            }, id);
          await second.click();
          await previewClick('unknown');
          assert.equal(await slots.nth(2).getAttribute('data-current'), '');
          await previewClick(previewId);
          await page.waitForFunction(() => document.body.dataset.focusChat === 'chat');
          assert.equal(await tile.getAttribute('data-current'), '');
          // Even two tiles of the same chat have independent focus.
          await input.click();
          await previewClick(previewId);
          assert.equal(await tile.getAttribute('data-current'), '');
          await input.click();
          await approve('close', 0);
          await second.click();
          previewAction = { action: 'close', id: 'multi-close', expires: Date.now() + 30000 };
          await page.evaluate(() => window.dispatchEvent(new Event('focus')));
          await twinApp.waitFor({ state: 'hidden' });
          await previewClick(previewId);
          assert.equal(await slots.nth(2).getAttribute('data-current'), '');
          assert.equal(await twin.inputValue(), 'Shared draft');
          assert.equal(await slots.count(), 6);
          assert.equal(await input.inputValue(), 'Shared draft');
          assert.equal(await second.inputValue(), 'Different question');
          assert.equal(previewRequests, 1);
          previewAction = undefined;
          liveApp = false;
          previewRequests = 0;
          await tile.getByRole('button', { name: 'View · Chat' }).click();
          await page
            .getByRole('dialog', { name: /View/ })
            .getByRole('button', { name: 'Preview', exact: true })
            .click();
          await tile.locator('[data-preview-panel] input[type=file]').setInputFiles({
            name: 'plant.html',
            mimeType: 'text/html',
            buffer: Buffer.from('<button style="width:100%;height:95vh">Water</button>')
          });
          const frame = tile.locator('iframe[title="Preview of plant.html"]');
          await frame.contentFrame().getByText('Water').waitFor();
          await second.click();
          // The device preview scales the entire iframe. Click in window coordinates.
          const rect = await frame.boundingBox();
          assert(rect);
          await page.mouse.click(rect.x + rect.width / 2, rect.y + rect.height / 2);
          assert(await frame.evaluate((el) => document.activeElement === el));
          await page.waitForFunction(() => document.body.dataset.focusChat === 'chat');
          assert.equal(await tile.getAttribute('data-current'), '');
          await tile.getByRole('button', { name: 'Close plant.html' }).click();
          await tile.getByRole('button', { name: 'View · Preview' }).click();
          await page
            .getByRole('dialog', { name: /View/ })
            .getByRole('button', { name: 'Changes' })
            .click();
          const destination = slots.nth(3);
          await destination.getByRole('button', { name: 'New chat' }).click();
          await destination.getByRole('button', { name: 'Outside folders' }).waitFor();
          const findFolder = destination.getByLabel('Search folders');
          await findFolder.fill('herbs');
          const indoor = destination.getByRole('button', { name: 'Plants / Indoor / Herbs' });
          const outdoor = destination.getByRole('button', { name: 'Plants / Outdoor / Herbs' });
          await indoor.waitFor();
          await outdoor.waitFor();
          await findFolder.fill('outdoor / herbs');
          assert.equal(await indoor.count(), 0);
          await outdoor.waitFor();
          await findFolder.fill('plant');
          await destination.getByRole('button', { name: 'Plants', exact: true }).waitFor();
          await capture('multi');
          await slots.nth(0).locator('[data-tile-handle]').dragTo(slots.nth(2));
          assert.equal(
            await page.locator('body').getAttribute('data-drag-title'),
            'Watering reminders'
          );
          assert.equal(await input.inputValue(), 'Different question');
          await button('2 chats').click();
          await button('Previous chats').click();
          await page.setViewportSize({ width: 920, height: 740 });
          await page.waitForFunction(
            () => document.querySelectorAll('.board > .tile:not([hidden])').length === 2
          );
          await checkWidth();
          await capture('multi-narrow');
          await button('Next chats').click();
          assert.equal(await input.inputValue(), 'Shared draft');
          await button('Expand chat').first().click();
          assert.equal(await slots.count(), 1);
          await button('Restore grid').first().click();
          await button('Clear').click();
          assert.equal(await page.locator('.board > .tile.empty').count(), 6);
          assert.equal(await slots.count(), 2);
          await button('Undo').click();
          assert.equal(await input.inputValue(), 'Shared draft');
          await button('Exit Multi Chat').click();
          await button('Multi Chat').waitFor();
          assert.equal(await input.inputValue(), 'Shared draft');
          await input.fill('');
          await page.setViewportSize({ width: 1920, height: 1080 });
          privateHerbs = true;
          await load();
          await button('Multi Chat').click();
          await button('Previous chats').click();
          const masked = slots.first();
          const reveal = masked.getByRole('button', { name: 'Show Private Chat' });
          await reveal.waitFor();
          assert.equal(await slots.count(), 2);
          assert.equal(await masked.locator('.chat-composer').count(), 0);
          assert(!(await masked.innerText()).includes('Kitchen herbs'));
          const dot = list.getByRole('img', { name: 'Unread messages' });
          await dot.waitFor();
          await capture('private-grid');
          await reveal.click();
          await masked.locator('.chat-composer textarea:visible').first().waitFor();
          await dot.waitFor({ state: 'hidden' });
          await button('Exit Multi Chat').click();
          await button('Changes').waitFor();
          await page.keyboard.press(mod + '+Shift+p');
          await button('Close workbench').waitFor();
          await page.waitForFunction(
            () =>
              JSON.parse(localStorage.getItem('uuli.workbench.chat.herbs') || 'null')?.right.open
          );
          await load();
          await page.evaluate(async () => {
            const entry = '/entry.js';
            (await import(entry)).switchChat('herbs');
          });
          await page.getByRole('button', { name: 'Preview', pressed: true, exact: true }).waitFor();
          await button('Multi Chat').click();
          await reveal.waitFor();
          await button('Clear').click();
          await capture('empty-grid');
          manyFolders = true;
          await load();
          await button('Multi Chat').click();
          await slots.first().getByText('Pick a chat from the sidebar').waitFor();
          assert.equal(await page.locator('.board > .tile.empty').count(), 6);
          assert(await button('Clear').isDisabled());
          await list.getByRole('link', { name: /Watering reminders/ }).click();
          await slots.first().getByTitle('Rename chat').waitFor();
          await button('6 chats').click();
          const empty = slots.nth(4);
          const newChat = empty.getByRole('button', { name: 'New chat', exact: true });
          const addFolder = empty.getByRole('button', { name: 'New Folder', exact: true });
          const folderName = empty.getByRole('textbox', { name: 'Folder name' });
          const parent = empty.getByLabel('Parent folder');
          const create = empty.getByRole('button', { name: 'Create folder and chat' });
          await newChat.click();
          const filter = empty.getByLabel('Search folders');
          const result = empty.getByRole('button', {
            name: 'Plants / Outdoor / Raised bed 80',
            exact: true
          });
          const fieldBox = await filter.locator('..').boundingBox();
          const buttonBox = await addFolder.boundingBox();
          const tileBox = await empty.boundingBox();
          assert(fieldBox && buttonBox && tileBox);
          assert.equal(fieldBox.height, buttonBox.height);
          assert.equal(fieldBox.y, buttonBox.y);
          assert(
            fieldBox.y - tileBox.y < 60 &&
              tileBox.x + tileBox.width - buttonBox.x - buttonBox.width <= 16
          );
          await capture('folder-browser');
          await result.scrollIntoViewIfNeeded();
          const lastBox = await result.boundingBox();
          assert(lastBox && lastBox.y + lastBox.height > tileBox.y + tileBox.height - 20);
          assert.deepEqual(await addFolder.boundingBox(), buttonBox);
          await empty.getByRole('button', { name: 'Collapse all' }).click();
          assert.equal(await result.count(), 0);
          await filter.fill('Raised bed 80');
          await result.waitFor();
          await filter.press('ArrowDown');
          assert(await result.evaluate((el) => el === document.activeElement));
          await result.press('ArrowUp');
          assert(await filter.evaluate((el) => el === document.activeElement));
          await filter.fill('');
          await empty.getByRole('button', { name: 'Expand all' }).click();
          await empty
            .getByRole('button', { name: 'Collapse Plants / Outdoor', exact: true })
            .click();
          assert.equal(await result.count(), 0);
          await empty.getByRole('button', { name: 'Expand Plants / Outdoor', exact: true }).click();
          await filter.fill('Seedlings');
          await addFolder.click();
          assert.equal(await folderName.inputValue(), 'Seedlings');
          assert(await folderName.evaluate((el) => el === document.activeElement));
          await empty.getByRole('button', { name: 'Cancel' }).click();
          assert.equal(await filter.inputValue(), 'Seedlings');
          assert.equal(madeFolders.length, 0);
          await filter.fill('');
          await addFolder.click();
          await folderName.fill('   ');
          assert(await create.isDisabled());
          await folderName.fill('  Spring   bulbs  ');
          await parent.click();
          await page.getByRole('option', { name: 'Plants / Outdoor / Herbs' }).click();
          await capture('new-folder');
          await create.click();
          await empty.locator('.chat-composer textarea:visible').first().waitFor();
          assert.deepEqual(madeFolders[0], {
            id: 'folder-0',
            name: 'Spring bulbs',
            parent_id: 'beds'
          });
          assert.equal(madeChats[0].folder_id, madeFolders[0].id);
          assert.equal(await empty.getAttribute('data-current'), '');
          await slots.first().getByTitle('Rename chat').waitFor();
          await empty.getByRole('button', { name: 'Remove from grid' }).click();
          await newChat.click();
          await empty
            .getByRole('button', { name: 'Plants / Outdoor / Herbs / Spring bulbs' })
            .waitFor();
          await addFolder.click();
          assert.equal(await parent.innerText(), 'Top level');
          await folderName.fill('Seedlings');
          refuseChat = true;
          await folderName.press('Enter');
          await empty.getByRole('status').waitFor();
          refuseChat = false;
          await empty.getByRole('button', { name: 'Retry chat' }).click();
          await empty.locator('.chat-composer textarea:visible').first().waitFor();
          assert.equal(madeFolders.length, 2);
          assert.equal(madeFolders[1].parent_id, null);
          assert.equal(madeChats[1].folder_id, madeFolders[1].id);
          await slots.first().locator('.chat-composer textarea:visible').first().click();
          await button('Exit Multi Chat').click();
          await page.evaluate(() => {
            localStorage.removeItem('uuli.multi-chat.v1');
            localStorage.removeItem('uuli.workbench.chat.herbs');
          });
          manyFolders = false;
          privateHerbs = false;
          reviewing = false;

          // Register the later card first. Neither creation order nor focus determines
          // where a request lands, and another chat's preview is never eligible.
          liveApp = true;
          await load();
          await button('Multi Chat').click();
          const preparePreview = async (title: string, pos: number) => {
            const slot = slots.nth(pos);
            await slot.getByRole('button', { name: 'Open a chat from the sidebar here' }).click();
            await list.getByRole('link', { name: new RegExp(title) }).click();
            await slot.getByTitle('Rename chat').waitFor();
            if (!(await slot.locator('[data-preview-panel]').isVisible())) {
              await slot.getByRole('button', { name: /^View · / }).click();
              await page
                .getByRole('dialog', { name: /View/ })
                .getByRole('button', { name: 'Preview', exact: true })
                .click();
            }
            await slot.getByText('Open a local preview').waitFor();
          };
          await preparePreview('Kitchen herbs', 1);
          await preparePreview('Watering reminders', 5);
          await preparePreview('Watering reminders', 3);
          const originCard = slots.first();
          const originEditor = originCard.locator('.chat-composer textarea:visible').first();
          await originEditor.fill('Keep typing here');
          await approve('open', 0, 'land-in-preview');
          await slots.nth(5).locator('[data-tile-handle]').dragTo(slots.nth(2));
          await slots.nth(2).getByText('Open a local preview').waitFor();
          await tile.getByRole('button', { name: 'View · Preview' }).focus();
          previewAction = { action: 'open', id: 'land-in-preview', expires: Date.now() + 30000 };
          await page.evaluate(() => window.dispatchEvent(new Event('focus')));
          const landing = slots.nth(2);
          await landing.getByRole('img', { name: 'Live' }).waitFor();
          await tile.getByText('Open a local preview').waitFor();
          await slots.nth(3).getByText('Open a local preview').waitFor();
          assert.equal(await originEditor.inputValue(), 'Keep typing here');
          assert.equal(await tile.getAttribute('data-current'), '');
          await originCard.getByRole('link', { name: 'Open Garden' }).click();
          await landing.locator('a[href="http://127.0.0.1:3201/plants"]').waitFor();
          await originCard.getByRole('button', { name: 'Open attached image 1' }).click();
          await landing
            .locator('[data-preview-panel]')
            .getByRole('img', { name: 'Attached image 1' })
            .waitFor();
          assert.equal(await originEditor.inputValue(), 'Keep typing here');
          assert.equal(await originCard.getAttribute('data-current'), '');
          await capture('preview-destination');
          // Both matching previews are now off the visible page.
          await button('2 chats').click();
          await originCard.getByRole('link', { name: 'Open Garden' }).click();
          await originCard.getByRole('img', { name: 'Live' }).waitFor();
          await tile.getByText('Open a local preview').waitFor();
          await button('Exit Multi Chat').click();
          await page.evaluate(() => localStorage.removeItem('uuli.multi-chat.v1'));
          liveApp = false;
          previewAction = undefined;
          previewRequests = 0;
          twoChats = false;
          await page.setViewportSize({ width: 1280, height: 800 });
        }
        await load();
        const tools = button('Chat options');
        await button('Terminal').waitFor();
        await capture('single');
        await tools.click();
        await page.getByRole('button', { name: /Run tests/ }).waitFor();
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
        const filters = page.getByRole('radiogroup', { name: 'Search filters' });
        const selected = async (name: string) => {
          const tab = filters.getByRole('radio', { name, checked: true, exact: true });
          assert(await tab.evaluate((el) => el === document.activeElement), name);
        };
        const choices = page.getByRole('listbox').getByRole('option');
        const press = (key: string) => page.keyboard.press(key);
        await box.fill('watering');
        await press('ArrowDown');
        await selected('All');
        await press('ArrowRight');
        await selected('Chats');
        assert.equal(await choices.count(), 1);
        await press('ArrowRight');
        await selected('Messages');
        await choices.filter({ hasText: 'Try watering the herbs early.' }).waitFor();
        assert.equal(await choices.count(), 2);
        await capture('search-filters');
        await press('ArrowDown');
        assert.equal(await box.getAttribute('aria-activedescendant'), 'palette-chat-chat');
        await press('ArrowDown');
        assert.equal(await box.getAttribute('aria-activedescendant'), 'palette-message-msg');
        await press('Enter');
        await button('Back').click();
        await press('ArrowDown');
        await selected('Messages');
        await press('ArrowRight');
        await selected('Folders');
        assert.equal(await choices.count(), 0);
        await press('ArrowUp');
        assert(await box.evaluate((el) => el === document.activeElement));
        await box.fill('');
        await choices.filter({ hasText: 'Plants' }).waitFor();
        await press('ArrowDown');
        await press('ArrowRight');
        await selected('Projects');
        await choices.filter({ hasText: 'Garden' }).first().waitFor();
        await press('ArrowRight');
        await selected('Tasks');
        await page.keyboard.type('watering');
        assert.equal(await box.inputValue(), 'watering');
        await choices.filter({ hasText: 'Check watering timer' }).waitFor();
        await press('ArrowDown');
        await press('ArrowDown');
        assert.equal(await box.getAttribute('aria-activedescendant'), 'palette-item-check');
        await press('ArrowUp');
        await selected('Tasks');
        await press('ArrowLeft');
        await selected('Projects');
        await press('Escape');
        await page.keyboard.press(mod + '+k');
        await filters.getByRole('radio', { name: 'All', checked: true }).waitFor();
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
        if (mac) {
          await page.getByRole('button', { name: /^Split terminal/ }).click();
          const firstPane = page.getByRole('group', { name: 'Terminal pane 1' });
          const secondPane = page.getByRole('group', { name: 'Terminal pane 2' });
          await secondPane.getByRole('button', { name: 'bash 2', exact: true }).dblclick();
          const name = secondPane.getByRole('textbox', { name: 'Terminal name' });
          await name.fill('Server');
          await name.press('Enter');
          await firstPane.getByRole('button', { name: 'New terminal', exact: true }).click();
          await firstPane
            .getByRole('button', { name: 'bash 3', exact: true, pressed: true })
            .waitFor();
          await secondPane
            .getByRole('button', { name: 'Server', exact: true, pressed: true })
            .waitFor();
          assert.equal(
            await firstPane.getByRole('button', { name: 'Server', exact: true }).count(),
            0
          );
          await capture('terminal-split');
        }
        // A layout is not permission to start another shell.
        await load();
        const restoredTerminal = page.getByRole('region', { name: 'Bottom dock', exact: true });
        await restoredTerminal.getByRole('button', { name: 'Open terminal', exact: true }).click();
        await page.locator('.xterm').waitFor();
        await button('Resize bottom dock').press('ArrowUp');
        await page.keyboard.press(mod + '+k');
        await box.fill('checks');
        await page.keyboard.press('Enter');
        await button('bash 1 Output').click();
        await page.locator('.xterm').waitFor();
        await page.keyboard.press(mod + '+Shift+d');
        await page.getByText('src/reminders.ts', { exact: true }).first().waitFor();
        await page.getByRole('region', { name: 'Bottom dock' }).waitFor();
        await page.locator('.xterm').waitFor();
        await capture('both');
        await button('Expand inspector').click();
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
        await button('Show beside chat').click();
        await splitter.waitFor({ state: 'hidden' });
        await button('Files').click();
        await page.getByLabel('Filter files').waitFor();
        assert.equal(await splitter.count(), 0);
        await button('Files').click();
        const initialWidth = await page
          .locator('[aria-label=Workbench]')
          .evaluate((el) => el.clientWidth);
        const resize = button('Resize workbench');
        await resize.focus();
        await page.keyboard.press('ArrowLeft');
        await page.waitForFunction(
          (expected) => document.querySelector('[aria-label=Workbench]')?.clientWidth === expected,
          initialWidth + 16
        );
        const bounds = await resize.boundingBox();
        assert(bounds);
        await page.mouse.move(bounds.x + 4, bounds.y + 20);
        await page.mouse.down();
        await page.mouse.move(bounds.x + 20, bounds.y + 20);
        await page.mouse.up();
        await page.waitForFunction(
          (expected) => document.querySelector('[aria-label=Workbench]')?.clientWidth === expected,
          initialWidth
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
          initialWidth + 400
        );
        await capture('right-files');
        await resize.dblclick();
        await splitter.waitFor({ state: 'hidden' });
        const rail = page.getByRole('separator', { name: 'Resize the sidebar' });
        await rail.press('ArrowRight');
        assert.equal(await rail.getAttribute('aria-valuenow'), '372');
        await rail.dblclick();
        assert.equal(await rail.getAttribute('aria-valuenow'), '356');
        for (const width of [920, 1280, 1440, 1920]) {
          await page.setViewportSize({
            width: Math.round(width / scale),
            height: Math.round(
              (width === 920 ? 740 : width === 1280 ? 800 : width === 1440 ? 900 : 1080) / scale
            )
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
        await page.getByText('Open a local preview').waitFor();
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
        await button('Expand inspector').click();
        await load();
        await button('Show beside chat').click();
        await button('Resize workbench').waitFor();
        remote = true;
        await load();
        await page.getByTitle('Project hosts').first().click();
        await page.getByText(/uses the host’s login/).waitFor();
        await page.keyboard.press('Escape');
        await tools.click();
        await page.getByRole('button', { name: /Project actions/ }).waitFor();
        assert.equal(await page.getByRole('button', { name: /Run tests/ }).count(), 0);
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
        assert.equal(await page.getByText('Open a local preview').isVisible(), false);
        remote = false;
        if (mac) {
          liveApp = true;
          await page.evaluate(() => localStorage.removeItem('uuli.workbench.chat.chat'));
          await page.setViewportSize({ width: 1440, height: 900 });
          await load();
          const app = page.getByRole('region', { name: 'App preview' });
          const gardenLink = page.getByRole('link', { name: 'Open Garden', exact: true });
          await page
            .locator('[title="1 running servers"], [title="1 running server"]')
            .first()
            .waitFor({ state: 'attached' });
          await gardenLink.click();
          await app.getByRole('img', { name: 'Live' }).waitFor();
          const external = app.getByRole('link', { name: 'Open in browser' });
          assert.equal(await external.getAttribute('href'), 'http://127.0.0.1:3201/plants');
          assert.equal(await external.getAttribute('target'), '_blank');
          const pane = await app.boundingBox();
          const link = await gardenLink.boundingBox();
          assert(
            pane && link && pane.width > 400 && pane.x >= link.x + link.width && pane.height > 450
          );
          await capture('app-preview');
          await app.getByRole('combobox', { name: 'Preview width' }).click();
          await page.getByRole('option', { name: 'Mobile', exact: true }).click();
          await app.locator('[data-width="390"][data-height="844"]').waitFor();
          await app.getByRole('combobox', { name: 'Preview width' }).click();
          await page.getByRole('option', { name: 'Full', exact: true }).click();
          await button('Reload app preview').click();
          await app.getByRole('img', { name: 'Live' }).waitFor();
          assert.equal(previewRequests, 2);
          await button('Close workbench').click();
          await app.waitFor({ state: 'hidden' });
          await button('Chat options').click();
          await page
            .getByRole('dialog', { name: 'Chat options' })
            .getByRole('button', { name: 'Servers', exact: true })
            .click();
          await button('Open Garden on port 3201').click();
          await app.getByRole('img', { name: 'Live' }).waitFor();
          assert.equal(await external.getAttribute('href'), 'http://127.0.0.1:3201/');
          assert.equal(previewRequests, 3);
          await button('Open Garden on port 3201').waitFor();
          await button('Close bottom dock').click();
          await app.getByRole('img', { name: 'Live' }).waitFor();
          await button('Close workbench').click();
          await app.waitFor({ state: 'hidden' });
          previewAction = { action: 'open', id: 'from-tool', expires: Date.now() + 30000 };
          await page.evaluate(() => window.dispatchEvent(new Event('focus')));
          await app.getByRole('img', { name: 'Live' }).waitFor();
          assert.equal(previewRequests, 4);
          assert.equal(await external.getAttribute('href'), 'http://127.0.0.1:3201/');
          previewAction = { action: 'close', id: 'close-from-tool', expires: Date.now() + 30000 };
          await page.evaluate(() => window.dispatchEvent(new Event('focus')));
          // Closing the root app should leave the previously opened /plants tab.
          await app.locator('a[href="http://127.0.0.1:3201/plants"]').waitFor();
          await app.getByRole('img', { name: 'Live' }).waitFor();
          assert.equal(previewRequests, 5);
          previewAction = { action: 'close', id: 'close-last', expires: Date.now() + 30000 };
          await page.evaluate(() => window.dispatchEvent(new Event('focus')));
          await app.waitFor({ state: 'hidden' });
          assert.equal(
            await page.getByRole('region', { name: 'Workbench', exact: true }).count(),
            0
          );
          previewAction = { action: 'open', id: 'reopen', expires: Date.now() + 30000 };
          await page.evaluate(() => window.dispatchEvent(new Event('focus')));
          await app.getByRole('img', { name: 'Live' }).waitFor();
          assert.equal(previewRequests, 6);
          await button('Split workbench').click();
          const otherPane = page.getByRole('group', { name: 'Second inspector pane' });
          await otherPane.getByRole('button', { name: 'Preview', exact: true }).click();
          await otherPane
            .getByRole('button', { name: /Garden/ })
            .first()
            .click();
          await otherPane.getByRole('img', { name: 'Live' }).waitFor();
          assert.equal(await app.count(), 2);
          await capture('two-app-previews');
          previewAction = { action: 'close', id: 'close-second', expires: Date.now() + 30000 };
          await page.evaluate(() => window.dispatchEvent(new Event('focus')));
          await otherPane.waitFor({ state: 'hidden' });
          await app.getByRole('img', { name: 'Live' }).waitFor();
          assert.equal(previewRequests, 7);
          await button('Close workbench').click();
          await app.waitFor({ state: 'hidden' });
          const thumbnail = button('Open attached image 1');
          for (let i = 0; i < 2; i++) {
            if (i) await load();
            await thumbnail.locator('img').evaluate((img: HTMLImageElement) => img.decode());
            await thumbnail.click();
            const pane = page.getByRole('region', { name: 'Workbench', exact: true });
            await pane.getByRole('img', { name: 'Attached image 1' }).waitFor();
            await pane.getByRole('button', { name: 'Actual size' }).click();
            await pane.getByRole('button', { name: 'Fit', exact: true }).click();
            await capture('attached-image');
            await button('Close workbench').click();
          }
          assert.equal(previewRequests, 7);
          liveApp = false;
        }
        project = false;
        await load();
        await page.getByText('Show me the difference in my reminder schedule.').waitFor();
        assert.equal(await page.getByRole('region', { name: 'Workbench', exact: true }).count(), 0);
        if (mac) {
          // Parent teams use the workbench even in chats without a checkout.
          await page.route('**/codex-mark.svg', (r) =>
            r.fulfill({ path: root + 'static/codex-mark.svg' })
          );
          await page.route('**/agent-portraits.png', (r) =>
            r.fulfill({ path: root + 'static/agent-portraits.png' })
          );
          const teams = button('Teams');
          assert.equal(await teams.count(), 0);
          const garden = {
            id: 'watering',
            parent: row.id,
            title: 'Review the watering schedule',
            folder: row.folder_id,
            idx: 1,
            runstate: 'running',
            status: 'running',
            started: Date.now() - 120000,
            stages: ['Choose a schedule', 'Check the reminders'].map((name, i) => ({
              name,
              agent: i ? 'Scout' : 'Mira',
              children: [],
              attempts: [
                {
                  taskId: 'task' + i,
                  attempt: 1,
                  agent: i ? 'Scout' : 'Mira',
                  status: i ? 'running' : 'completed'
                }
              ]
            }))
          };
          const companion = { ...garden, id: 'soil', title: 'Plan the soil checks' };
          let parentRuns = [garden, companion];
          let legacyPolls = 0;
          await page.route('**/api/agents?*', (r) => {
            const query = new URL(r.request().url()).searchParams;
            if (query.has('sidebar'))
              return r.fulfill({ json: { runs: parentRuns, summaries: [], waiting: [] } });
            if (query.has('library'))
              return r.fulfill({
                json: {
                  agents: [
                    { id: 'Mira', name: 'Mira', icon: 'portrait:pm' },
                    { id: 'Scout', name: 'Scout', icon: 'portrait:reviewer' }
                  ],
                  removed: [],
                  profiles: []
                }
              });
            if (query.has('details') && query.has('path'))
              return r.fulfill({
                json: {
                  patch:
                    'diff --git a/garden.ts b/garden.ts\n--- a/garden.ts\n+++ b/garden.ts\n@@ -4,2 +4,2 @@\n-const water = 3;\n+const water = 2;\n // days\n@@ -18 +18 @@\n-check(3);\n+check(2);\n'
                }
              });
            if (query.has('details'))
              return r.fulfill({
                json: {
                  version: 1,
                  events: [],
                  profiles: [],
                  previews: [],
                  linked: true,
                  receipt: {
                    changedFiles: [
                      { path: 'garden.ts', added: 2, removed: 2 },
                      { path: 'tools/plan.ts', added: 1, removed: 0 }
                    ]
                  },
                  stages: garden.stages.map((s, i) => ({
                    id: 's' + i,
                    name: s.name,
                    agentId: s.agent,
                    role: i ? 'review' : 'pm',
                    modelSpec: { provider: 'codex', model: 'gpt-5.4', mode: 'plan' }
                  })),
                  steps: garden.stages.map((s, i) => ({
                    ...s.attempts[0],
                    stage: 's' + i,
                    task: s.attempts[0].taskId,
                    child: i ? undefined : 'worker',
                    summary: i ? undefined : 'Basil needs water every other day.',
                    tokens: 100,
                    ms: 1000
                  }))
                }
              });
            if (query.get('parent') === row.id) {
              const run = parentRuns.find((team) => team.id === query.get('workerRun'));
              if (!query.has('workerRun')) legacyPolls++;
              return r.fulfill({
                json: run
                  ? [
                      {
                        ...run,
                        started: new Date(run.started).toISOString(),
                        tokens: '200',
                        chain: run.stages.map((s) => s.name),
                        stage: run.stages[1].name,
                        task: 'task1',
                        child: 'gardener',
                        version: 1,
                        agent: 'Scout',
                        goal: 'Check reminders',
                        cli: 'codex',
                        managed: true,
                        built: true
                      }
                    ]
                  : []
              });
            }
            return r.fallback();
          });
          const panel = page.getByRole('region', { name: 'Teams in this chat' });
          const parentBox = page.getByRole('textbox', { name: 'Message Uuli', exact: true });
          await page.setViewportSize({ width: 1440, height: 928 });
          await load();
          await teams.waitFor();
          assert.match(await teams.innerText(), /2/);
          await parentBox.fill('Remember the mint too.');
          const watch = (title: string) =>
            page
              .getByRole('article', { name: 'Workflow · ' + title })
              .getByRole('link', { name: /Watch the work/ });
          await watch(companion.title).click();
          await button('Select team · ' + companion.title).waitFor();
          await parentBox.waitFor();
          await watch(garden.title).click();
          const picker = button('Select team · ' + garden.title);
          await picker.click();
          await button('Team activity').click();
          await panel.getByRole('heading', { name: 'Team activity' }).waitFor();
          await capture('teams-list');
          assert.equal(await teams.getAttribute('aria-expanded'), 'true');
          await button('Open team chat · ' + garden.title).click();
          await panel.getByText('Basil needs water every other day.', { exact: true }).waitFor();
          await panel.getByRole('radio', { name: 'Progress', exact: true }).waitFor();
          const face = panel.getByRole('link', { name: /^Open chat with Mira/ }).first();
          await face.hover();
          assert(
            await face.evaluate((el) => {
              const ring = el.getBoundingClientRect(),
                portrait = el.firstElementChild!.getBoundingClientRect();
              return (
                getComputedStyle(el).boxShadow !== 'none' &&
                ring.width === ring.height &&
                ring.width === portrait.width &&
                ring.height === portrait.height &&
                ring.top === portrait.top &&
                ring.left === portrait.left
              );
            })
          );
          await capture('teams-parent');
          assert.equal(await parentBox.inputValue(), 'Remember the mint too.');
          const panelGrip = button('Resize workbench');
          const panelWidth = () => panel.evaluate((el) => el.clientWidth);
          const first = await panelWidth();
          await panelGrip.press('ArrowLeft');
          assert.equal(await panelWidth(), first + 16);
          // The chosen team and width also survive a restart without a linked project.
          await picker.click();
          await button('Open team chat · ' + companion.title).click();
          const otherPicker = button('Select team · ' + companion.title);
          await otherPicker.waitFor();
          await load();
          await otherPicker.waitFor();
          await panelGrip.waitFor();
          assert.equal(await panelWidth(), first + 16);
          await panelGrip.dblclick();
          assert.equal(await panelWidth(), first);
          await otherPicker.click();
          await button('Team activity').click();
          await load();
          await panel.getByRole('heading', { name: 'Team activity' }).waitFor();
          await button('Close teams').click();
          assert.ok(await teams.evaluate((b) => b === document.activeElement));
          await teams.press('Enter');
          await panel.waitFor();
          await page.keyboard.press('Escape');
          await panel.waitFor({ state: 'hidden' });
          assert.ok(await teams.evaluate((b) => b === document.activeElement));
          assert.equal(legacyPolls, 0);

          // Watch the work keeps a dedicated Team view and its selected subtab.
          await page.setViewportSize({ width: 1920, height: 1080 });
          await button('Multi Chat').click();
          const cards = page.locator('.board > .tile:visible');
          const thread = cards.first();
          const teamCard = cards.nth(1);
          const laterTeam = cards.nth(4);
          for (const card of [laterTeam, teamCard]) {
            await card.getByRole('button', { name: 'Choose chat' }).click();
            await card.getByRole('button', { name: /Watering reminders/ }).click();
            await card.getByTitle('Rename chat').waitFor();
            if (
              !(await card.getByRole('button', { name: 'View · Team', exact: true }).isVisible())
            ) {
              await card.getByRole('button', { name: /View · / }).click();
              await page
                .getByRole('dialog', { name: /View/ })
                .getByRole('button', { name: 'Team', exact: true })
                .click();
            }
            await card.getByRole('button', { name: 'Select team · ' + garden.title }).waitFor();
          }
          await teamCard.getByRole('radio', { name: 'Map', exact: true }).click();
          await thread
            .getByRole('textbox', { name: 'Message Uuli', exact: true })
            .fill('Keep my draft');
          await thread
            .getByRole('article', { name: 'Workflow · ' + companion.title })
            .getByRole('link')
            .click();
          await teamCard
            .getByRole('button', { name: 'Select team · ' + companion.title })
            .waitFor();
          await teamCard.getByRole('radio', { name: 'Map', checked: true }).waitFor();
          await laterTeam.getByRole('button', { name: 'Select team · ' + garden.title }).waitFor();
          assert.equal(
            await thread.getByRole('textbox', { name: 'Message Uuli', exact: true }).inputValue(),
            'Keep my draft'
          );
          assert.equal(await thread.getAttribute('data-current'), '');
          await capture('watch-team');
          const openProgress = async (pane: typeof panel) => {
            await pane.getByRole('radio', { name: 'Progress', exact: true }).click();
            const completed = pane.getByRole('button', { name: 'Completed 1' });
            await completed.waitFor();
            if ((await completed.getAttribute('aria-expanded')) === 'false')
              await completed.click();
            return pane
              .locator('aside.expanded a[data-member-chat]')
              .filter({ hasText: 'Choose a schedule' });
          };
          await (await openProgress(teamCard)).click();
          await teamCard.locator('[data-member-window]').waitFor();
          assert.equal(
            await thread.getByRole('textbox', { name: 'Message Uuli', exact: true }).inputValue(),
            'Keep my draft'
          );
          await teamCard.getByRole('link', { name: 'Back to parent chat' }).click();
          await teamCard.locator('[data-member-window]').waitFor({ state: 'hidden' });
          for (const card of [laterTeam, teamCard])
            await card.getByRole('button', { name: 'Remove from grid' }).click();
          await watch(companion.title).click();
          await thread.getByRole('button', { name: 'Select team · ' + companion.title }).waitFor();
          await thread.getByRole('button', { name: 'View · Team', exact: true }).waitFor();
          await button('Exit Multi Chat').click();
          await button('Multi Chat').waitFor();
          await page.evaluate(() => localStorage.removeItem('uuli.multi-chat.v1'));
          await page.setViewportSize({ width: 1440, height: 928 });
          project = true;
          twoChats = true;
          parentRuns = [garden];
          await load();
          await teams.waitFor();
          assert.equal(await teams.getAttribute('aria-expanded'), 'false');
          await teams.click();
          const header = panel.getByRole('heading', { name: garden.title });
          await header.waitFor();
          await panel.getByText('Basil needs water every other day.', { exact: true }).waitFor();
          await panelGrip.press('ArrowLeft');
          const preferred = await panelWidth();
          // Same project, different chats. Change routes without remounting the page.
          const switchChat = (id: string) =>
            page.evaluate(async (target) => {
              const entry = '/entry.js';
              (await import(entry)).switchChat(target);
            }, id);
          await switchChat('herbs');
          await panel.waitFor({ state: 'hidden' });
          const workbench = page.getByRole('region', { name: 'Workbench', exact: true });
          await button('Changes').waitFor();
          await page.keyboard.press(mod + '+Shift+p');
          await workbench.getByRole('button', { name: 'Preview', pressed: true }).waitFor();
          await switchChat('chat');
          await header.waitFor();
          assert.equal(await panelWidth(), preferred);
          await switchChat('herbs');
          await workbench.getByRole('button', { name: 'Preview', pressed: true }).waitFor();
          assert.equal(await panel.count(), 0);
          await switchChat('chat');
          await panelGrip.waitFor();
          assert.equal(await panelWidth(), preferred);
          await load();
          await header.waitFor();
          await panelGrip.waitFor();
          assert.equal(await panelWidth(), preferred);
          await page.evaluate(() => document.documentElement.classList.add('dark'));
          await capture('teams-project-dark');
          const teamBox = panel.getByRole('textbox', { name: 'Message the team' });
          const note = 'Please check the weekend reminders too.';
          await teamBox.fill(note);
          await parentBox.fill('Keep this parent draft.');
          const member = page.locator('[data-member-window]');
          const backToParent = member.getByRole('link', { name: 'Back to parent chat' });
          for (const link of [
            face,
            panel.locator('.post h3 a').first(),
            panel.getByRole('link', { name: /^Open chat · Mira/ }).first()
          ]) {
            await link.click();
            await member.getByText('The soil is damp today.', { exact: true }).waitFor();
            await member.locator('.chat-composer textarea:visible').first().waitFor();
            await header.waitFor();
            assert.equal(
              await page.getByRole('complementary', { name: 'Workflow plan' }).count(),
              0
            );
            assert.equal(await page.locator('.chat-composer textarea:visible').count(), 1);
            assert.equal(await teamBox.inputValue(), note);
            await capture('member-in-chat');
            await backToParent.click();
            await member.waitFor({ state: 'hidden' });
            assert.equal(await parentBox.inputValue(), 'Keep this parent draft.');
            assert.equal(await teamBox.inputValue(), note);
          }
          const progressLink = await openProgress(panel);
          await progressLink.locator('.provider').last().hover();
          await progressLink.getByText('Codex · GPT-5.4', { exact: true }).waitFor();
          await capture('team-progress-model');
          await progressLink.click();
          await member.getByText('The soil is damp today.', { exact: true }).waitFor();
          await backToParent.click();
          assert.equal(await parentBox.inputValue(), 'Keep this parent draft.');
          await parentBox.fill('');
          await panel.getByRole('radio', { name: 'Diff', exact: true }).click();
          const diff = panel.getByRole('region', { name: 'Team diff' });
          const fileFilter = diff.getByRole('searchbox', { name: 'Filter files' });
          await fileFilter.fill('garden');
          assert.equal(await diff.getByText('tools/plan.ts').count(), 0);
          await diff.getByRole('button', { name: /garden.ts/ }).click();
          await diff.getByRole('radio', { name: 'Unified', checked: true }).waitFor();
          await button('Expand inspector').click();
          await diff.getByRole('radio', { name: 'Split', checked: true }).waitFor();
          await diff.locator('.line.split .removed').first().waitFor();
          await diff.getByRole('button', { name: 'Next change' }).click();
          await diff.getByText('2 of 2 changes').waitFor();
          await capture('team-diff-wide');
          await diff.getByRole('radio', { name: 'Unified' }).click();
          await diff.locator('.line:not(.split) .added').first().waitFor();
          await button('Show beside chat').click();
          await diff.getByRole('radio', { name: 'Split' }).click();
          await diff
            .getByRole('button', { name: 'Comment on updated line 4', exact: true })
            .click();
          await diff.getByRole('textbox', { name: 'Review comment' }).fill('Verify this amount.');
          await diff.getByRole('button', { name: /Add to chat/ }).click();
          assert.match(
            await parentBox.inputValue(),
            /Verify this amount\.[\s\S]*garden.ts[\s\S]*const water = 2/
          );
          await parentBox.fill('');
          await panel.getByRole('radio', { name: 'Chat', exact: true }).click();
          const split = button('Split workbench');
          const splitGrip = button('Resize inspector panes');
          const changes = page.getByRole('region', { name: 'Review changes' });
          const feed = panel.locator('.feed');
          await split.click();
          await changes.waitFor();
          const stacked = await panel.boundingBox();
          const lower = await changes.boundingBox();
          assert(stacked && lower && lower.y >= stacked.y + stacked.height - 1);
          assert((await feed.evaluate((el) => el.clientHeight)) >= 140);
          await capture('teams-stacked');
          await page.setViewportSize({ width: 1280, height: 800 });
          await page.keyboard.press(mod + '+j');
          await page.locator('.xterm').waitFor();
          await teamBox.waitFor();
          await capture('teams-four-small');
          await button('Close bottom dock').click();
          await page.setViewportSize({ width: 1440, height: 928 });
          for (let i = 0; i < 5; i++) await splitGrip.press('ArrowUp');
          assert((await feed.evaluate((el) => el.clientHeight)) >= 48);
          await capture('teams-short');
          await splitGrip.dblclick();
          const firstPane = workbench.getByRole('group', { name: 'First inspector pane' });
          const secondPane = workbench.getByRole('group', { name: 'Second inspector pane' });
          await secondPane.getByRole('button', { name: 'Team', exact: true }).click();
          await secondPane.getByRole('radio', { name: 'Progress', exact: true }).click();
          await firstPane.getByRole('radio', { name: 'Chat', checked: true }).waitFor();
          await secondPane.getByRole('radio', { name: 'Progress', checked: true }).waitFor();
          await capture('team-chat-progress');
          await secondPane.getByRole('button', { name: 'Preview', exact: true }).click();
          await secondPane.getByRole('button', { name: 'Team', exact: true }).click();
          await secondPane.getByRole('radio', { name: 'Progress', checked: true }).waitFor();
          await firstPane.getByRole('button', { name: 'Changes', exact: true }).click();
          await secondPane.getByRole('radio', { name: 'Progress', checked: true }).waitFor();
          await secondPane.getByRole('button', { name: 'Changes', exact: true }).click();
          await firstPane.getByRole('region', { name: 'Review changes' }).waitFor();
          await secondPane.getByRole('region', { name: 'Review changes' }).waitFor();
          await button('Close second pane').click();
          await panel.waitFor({ state: 'hidden' });
          await changes.waitFor();
          await teams.click();
          assert.equal(await teamBox.inputValue(), note);
          await page.setViewportSize({ width: 1920, height: 1080 });
          await split.click();
          await changes.waitFor();
          const beside = await panel.boundingBox();
          const rightPane = await changes.boundingBox();
          assert(beside && rightPane && rightPane.x >= beside.x + beside.width - 1);
          await capture('teams-side-by-side');
          for (let i = 0; i < 2; i++) {
            const direction = button('Change split direction');
            const path = (name: string) =>
              button(name).locator('svg path').first().getAttribute('d');
            assert.notEqual(await path('Unsplit workbench'), await path('Change split direction'));
            await direction.click();
          }
          await page.keyboard.press(mod + '+j');
          await page.locator('.xterm').waitFor();
          await panel.waitFor();
          await changes.waitFor();
          assert.equal(await teamBox.inputValue(), note);
          await capture('teams-and-terminal');
          await button('Close bottom dock').click();
          await button('Unsplit workbench').click();
          await changes.waitFor({ state: 'hidden' });
          await page.setViewportSize({ width: 1100, height: 740 });
          await panelGrip.waitFor();
          await parentBox.waitFor();
          const overflow = await page.evaluate(() =>
            [
              ...document.querySelectorAll<HTMLElement>(
                '.chat-header,[aria-label="Teams in this chat"],.chat-composer,.chat-lines'
              )
            ]
              .filter((el) => el.scrollWidth > el.clientWidth + 1)
              .map((el) => el.id || el.className)
          );
          assert.deepEqual(overflow, []);
          await capture('teams-small-split');
          await page.setViewportSize({ width: 1440, height: 928 });
          await page.waitForFunction(
            (width) =>
              document.querySelector('[aria-label="Teams in this chat"]')?.clientWidth === width,
            preferred
          );
          await page.setViewportSize({ width: 820, height: 740 });
          await panelGrip.waitFor({ state: 'hidden' });
          await button('Back to chat').waitFor();
          await face.click();
          await backToParent.waitFor();
          await panel.waitFor({ state: 'hidden' });
          await backToParent.click();
          await panel.waitFor();
          await capture('teams-narrow');
          await page.keyboard.press(mod + '+j');
          await page.locator('.xterm').waitFor();
          await panel.waitFor();
          assert.equal(await teamBox.inputValue(), note);
          await button('Close bottom dock').click();
          await button('Close teams').click();
          await parentBox.waitFor();
          await page.setViewportSize({ width: 1280, height: 800 });
          await teams.click();
          await panel.waitFor();
          parentRuns = [];
          await page.evaluate(() => window.dispatchEvent(new Event('focus')));
          await teams.waitFor({ state: 'hidden' });
          await panel.waitFor({ state: 'hidden' });
          await parentBox.waitFor();
          parentRuns = [garden];
          await page.evaluate(() => window.dispatchEvent(new Event('focus')));
          await teams.click();
          assert.equal(await teamBox.inputValue(), '');
          await teams.click();
          await panel.waitFor({ state: 'hidden' });
          await page.setViewportSize({ width: 1920, height: 1080 });
          await button('Multi Chat').click();
          const middle = page.locator('.board > .tile:visible').nth(1);
          await middle.getByRole('button', { name: 'Choose chat' }).click();
          await middle.getByRole('button', { name: /Watering reminders/ }).click();
          await middle.getByRole('button', { name: /View · / }).click();
          await page
            .getByRole('dialog', { name: /View/ })
            .getByRole('button', { name: 'Team', exact: true })
            .click();
          await middle.getByRole('radio', { name: 'Map', exact: true }).click();
          // A focused chat can show both inspectors while its grid copy stays on Map.
          await page.evaluate(async () => {
            const entry = '/entry.js';
            (await import(entry)).permits.asks = [
              {
                id: 'review-team',
                code: 'fixture',
                chat: 'chat',
                where: 'A chat',
                server: 'Uuli',
                tool: 'local',
                fields: [],
                once: true,
                created: Date.now()
              }
            ];
          });
          const focusList = page.locator('#sidebar');
          await focusList.getByRole('button', { name: /^Focus/ }).click();
          await focusList.locator('a[href="/chats/chat"]:visible').first().click();
          await page.evaluate(async () => {
            const entry = '/entry.js';
            (await import(entry)).permits.asks = [];
          });
          await teams.waitFor();
          if ((await teams.getAttribute('aria-expanded')) !== 'true') await teams.click();
          await panel.waitFor();
          if (!(await changes.isVisible())) await split.click();
          await changes.waitFor();
          await parentBox.waitFor();
          await panel.waitFor();
          await changes.getByText(/Checking changes/).waitFor({ state: 'hidden' });
          await capture('focus-team-changes');
          await button('Multi Chat').click();
          await middle.getByRole('radio', { name: 'Map', checked: true }).waitFor();
          await capture('focus-grid-map');
          await focusList.getByRole('button', { name: 'Chats', exact: true }).click();
          await button('Exit Multi Chat').click();
          await button('Multi Chat').waitFor();
          await switchChat('herbs');
          await page
            .locator('.chat-header')
            .getByText('Kitchen herbs', { exact: true })
            .first()
            .waitFor();
          await button('Multi Chat').click();
          await middle.getByRole('radio', { name: 'Map', checked: true }).waitFor();
          assert.equal(await page.locator('.board > .tile:visible').count(), 6);
          await capture('restored-map');
          await load();
          await button('Multi Chat').click();
          await middle.getByRole('radio', { name: 'Map', checked: true }).waitFor();
          assert.equal(await middle.getAttribute('data-current'), '');
          await button('Exit Multi Chat').click();
          project = false;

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
            r.request().method() === 'PATCH'
              ? r.fallback()
              : r.fulfill({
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
                      },
                      { id: 'follow-up', role: 'you', text: 'Show me a sample card.' }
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
          // Keep the test out of the system clipboard.
          await page.evaluate(() => {
            Object.defineProperty(navigator, 'clipboard', {
              value: {
                writeText: async (text: string) => {
                  document.body.dataset.copied = text;
                }
              }
            });
          });
          const prompt = page
            .locator('[data-prompt]')
            .filter({ hasText: 'Show me a sample card.' });
          await prompt.getByRole('button', { name: 'Copy', exact: true }).click();
          await prompt.getByRole('button', { name: 'Copied', exact: true }).waitFor();
          assert.equal(
            await page.locator('body').getAttribute('data-copied'),
            'Show me a sample card.'
          );
          await reply.getByRole('button', { name: 'Copy', exact: true }).waitFor();
          await prompt.getByRole('button', { name: 'More for your message' }).click();
          await page.getByRole('menuitem', { name: 'Run again' }).waitFor();
          assert.equal(await page.getByRole('menuitem', { name: 'Copy', exact: true }).count(), 0);
          await page.keyboard.press('Escape');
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
