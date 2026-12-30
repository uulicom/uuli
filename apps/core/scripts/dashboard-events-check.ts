// Run npm run build -w @uuli/core, then node apps/core/scripts/dashboard-events-check.ts.
// Real HTTP/1.1 sockets exercise the webview's connection limit. All data is invented.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createServer, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import { test, after, type TestContext } from 'node:test';
import { chromium, webkit, type Locator } from 'playwright-core';

const client = new URL('../build/client/', import.meta.url);
const entry = '_app/immutable/entry/';
const files = readdirSync(new URL(entry, client));
function entryFile(name: string) {
  const file = files.find((f) => f.startsWith(name + '.') && f.endsWith('.js'));
  assert(file, 'Build Core first');
  assert(/^[\w.-]+$/.test(file));
  return entry + file;
}
const entries = new Map([
  ['/_app/immutable/entry/start.js', entryFile('start')],
  ['/_app/immutable/entry/app.js', entryFile('app')]
]);
const html = `<!doctype html><html><body><div id="app" style="display:contents"></div>
  <script type="module">
    import * as kit from '/_app/immutable/entry/start.js'
    kit.init({base:'',assets:''})
    await kit.start(await import('/_app/immutable/entry/app.js'),document.getElementById('app'))
  </script></body></html>`;

const chats = ['Basil', 'Thyme', 'Rosemary', 'Dill', 'Mint', 'Sage'].map((title, i) => ({
  id: 'plant' + i,
  title,
  count: 1,
  providerMark: i === 0 ? 'gemini' : 'codex',
  unreadReply: i === 1 ? 'new' : undefined,
  updated_at: '2026-01-15T09:30:00.000Z'
}));
const started = Date.now() - 120000;
const active = Object.fromEntries(
  chats.map(({ id }) => [id, { started, last: started, updates: 0 }])
);
const teams = ['Water the herbs', 'Check the soil'].map((title, i) => ({
  id: 'run' + i,
  parent: chats[0].id,
  title,
  idx: i + 1,
  runstate: 'running',
  status: 'running',
  started,
  stages: ['Choose a schedule', 'Check reminders'].map((name, j) => ({
    name,
    agent: 'Scout',
    children: [],
    attempts: [
      { taskId: 'task' + j, attempt: 1, agent: 'Scout', status: j ? 'running' : 'completed' }
    ]
  }))
}));
const permits = [
  {
    id: 'card',
    code: 'fixture',
    chat: chats[0].id,
    where: 'A chat',
    server: 'Uuli',
    tool: 'local',
    fields: [],
    once: true,
    created: started,
    local: { title: 'Inspect garden', detail: 'Check plants' }
  }
];
const progress = (id: string) => ({ steps: [], draft: 'Checking ' + id, ms: 1000 });
const browser = await (process.env.WORKBENCH_WEBKIT ? webkit : chromium).launch({
  executablePath: process.env.WORKBENCH_WEBKIT
    ? process.env.PLAYWRIGHT_WEBKIT_EXECUTABLE_PATH
    : process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
});
after(() => browser.close());

async function dashboard(t: TestContext, route = '/chats/plant0') {
  const streams: string[] = [];
  const actions: unknown[] = [];
  const errors: string[] = [];
  let events: ServerResponse | undefined;
  let streamId: string | null = null;
  let revision = 0;
  let watched: string[] = [];
  let stallLibrary = false;
  // Route interception bypasses the browser connection pool. Serve both the bundle and the API.
  const server = createServer(async (req, res) => {
    const { pathname: path, searchParams: q } = new URL(req.url!, 'http://127.0.0.1');
    if (path.startsWith('/_app/immutable/') && /^\/[\w./-]+$/.test(path) && !path.includes('..')) {
      res.setHeader(
        'content-type',
        path.endsWith('.js')
          ? 'text/javascript'
          : path.endsWith('.css')
            ? 'text/css'
            : 'application/octet-stream'
      );
      return res.end(readFileSync(new URL(entries.get(path) ?? path.slice(1), client)));
    }
    if (path === '/chat-marks/gemini.svg' || path === '/chat-marks/codex.svg') {
      res.setHeader('content-type', 'image/svg+xml');
      return res.end(readFileSync(new URL(path.slice(1), client)));
    }
    if (path === route) {
      res.setHeader('content-type', 'text/html');
      return res.end(html);
    }
    let body = '';
    try {
      for await (const chunk of req) body += chunk;
    } catch (error) {
      // Changing tiles cancels superseded subscriptions, sometimes mid-upload.
      if (!req.aborted) errors.push(String(error));
      return;
    }
    if (path === '/api/page-error') errors.push(body);
    const json = (data: unknown, status = 200) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(data));
    };
    if (req.headers.accept?.includes('text/event-stream')) {
      streams.push(path);
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(': open\n\n');
      if (path === '/api/events') {
        streamId = q.get('id');
        events = res;
        res.write('event: permits\ndata: ' + JSON.stringify(permits) + '\n\n');
      }
      if (path === '/api/permits') res.write('data: ' + JSON.stringify(permits) + '\n\n');
      if (path.endsWith('/progress'))
        res.write('data: ' + JSON.stringify(progress(path.split('/')[3])) + '\n\n');
      return;
    }
    if (path === '/api/events' && req.method === 'POST') {
      const update = JSON.parse(body);
      if (!events || !streamId || update.streamId !== streamId) return json({}, 400);
      res.writeHead(204);
      if (update.revision <= revision) return res.end();
      revision = update.revision;
      watched = update.watch;
      for (const chatId of watched) {
        const data = { chatId, view: progress(chatId), cursor: '1' };
        events.write('event: progress\ndata: ' + JSON.stringify(data) + '\n\n');
      }
      return res.end();
    }
    if (path === '/api/agents') {
      if (req.method === 'POST') {
        actions.push(JSON.parse(body));
        return json({ ok: actions.length > 1 });
      }
      if (q.has('sidebar')) return json({ runs: teams, summaries: [], waiting: [] });
      if (q.has('library')) {
        if (stallLibrary) return;
        return json({ agents: [], removed: [], workflows: [], maxWorkers: 3, profiles: [] });
      }
      if (q.has('workerRun')) return;
      return json([]);
    }
    if (path === '/api/chats')
      return json({
        chats:
          route === '/chats/plant2'
            ? chats.map((c, i) => (i === 3 ? { ...c, context: 'agent:scout' } : c))
            : chats,
        active,
        links: {},
        rows: {},
        servers: [],
        previewRequests: []
      });
    const chat = chats.find((c) => path === '/api/chats/' + c.id);
    if (chat)
      return json({
        chat,
        thinking: true,
        messages: [{ id: 'q', role: 'you', text: 'Check ' + chat.title }]
      });
    if (path.endsWith('/progress') && q.has('snapshot'))
      return json({ active: true, view: progress(path.split('/')[3]) });
    if (path.endsWith('/work')) return json({ session: null, offers: [], actions: [] });
    if (path === '/api/chats/folders') return json({ folders: [] });
    if (path === '/api/chat-models') return json({ profiles: [], choice: null });
    if (path === '/api/projects') {
      const projects = Array.from({ length: 70 }, (_, i) => ({
        id: 'garden' + i,
        name: 'Garden ' + i,
        path: '~/Garden/' + i,
        code: true
      }));
      return json({ projects, chats: [], defaults: {} });
    }
    if (path === '/api/agents/faces')
      return json([{ id: 'scout', name: 'Scout', role: 'Gardener', icon: '' }]);
    if (path === '/api/unfinished') return json([]);
    if (path === '/api/platform')
      return json({
        os: 'darwin',
        macDesktop: true,
        worktreeDesktop: true,
        machine: 'Mac',
        features: {},
        sample: false
      });
    if (path === '/api/watch') return json({ on: false, paused: false, collecting: false });
    if (path === '/api/settings')
      return json({ agent: null, learning: 'ask', study: true, personalized: false, due: 0 });
    if (path === '/api/usage')
      return json({
        period: '7d',
        views: [
          {
            name: 'All providers',
            totals: { reported: 0, requests: 0 },
            features: [],
            largest: [],
            buckets: []
          }
        ]
      });
    return json({}, 404);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const page = await browser.newPage({
    viewport: { width: 1920, height: 1080 },
    reducedMotion: 'reduce'
  });
  t.after(async () => {
    try {
      await page.close();
    } finally {
      server.close();
      server.closeAllConnections();
    }
    assert.deepEqual(errors, []);
    assert.deepEqual(streams, ['/api/events']);
  });
  page.on('pageerror', (e) => errors.push(e.message));
  page.setDefaultTimeout(5000);
  await page.goto('http://127.0.0.1:' + address.port + route);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const link = (href: string) => page.locator('#sidebar a[href="/' + href + '"]');
  const agents = page.getByRole('heading', { name: 'Start with an agent' });
  async function multi(order = chats) {
    await page.evaluate(
      (slots) =>
        localStorage.setItem(
          'uuli.multi-chat.v1',
          JSON.stringify({ slots, preferred: 6, focus: 0, zoomed: false })
        ),
      order.map(({ id }) => ({ id, view: 'chat' }))
    );
    await button('Multi Chat').click();
    const tiles = page.locator('.board > .tile:visible');
    for (const [index, { id }] of order.entries())
      await tiles
        .nth(index)
        .getByText('Checking ' + id)
        .first()
        .waitFor();
    await button('Allow once').first().waitFor();
    await page.getByRole('article', { name: 'Workflow · ' + teams[1].title }).waitFor();
    return tiles.first();
  }
  return {
    page,
    link,
    agents,
    multi,
    actions,
    checkStreams() {
      assert.deepEqual(streams, ['/api/events']);
      assert(events && !events.destroyed);
      assert.deepEqual(
        [...watched].sort(),
        chats.map((c) => c.id)
      );
    },
    stall: (value: boolean) => {
      stallLibrary = value;
    }
  };
}

test('the standalone HUD signals a waiting approval', async (t) => {
  const { page } = await dashboard(t, '/hud');
  await page.locator('main.notify, [aria-label^="Notifications, 1 waiting"]').first().waitFor();
});

test('the standalone Pill counts a waiting approval', async (t) => {
  const { page } = await dashboard(t, '/pill');
  await page.getByRole('button', { name: 'Notifications, 1 waiting' }).waitFor();
});

async function quick(target: Locator, ready: Locator) {
  const start = performance.now();
  await target.click({ timeout: 2000 });
  await ready.waitFor({ timeout: 2000 });
  const elapsed = performance.now() - start;
  assert(elapsed < 2000, target + ' took ' + elapsed + ' ms');
}

test('chat marks leave agent portraits intact and unread dots after the title', async (t) => {
  const { page, link } = await dashboard(t, '/chats/plant2');
  const ordinary = link('chats/plant1');
  await ordinary.getByRole('img', { name: 'Codex' }).waitFor();
  await page.locator('h1 [aria-label="Codex"] img').waitFor();
  const agent = link('chats/plant3');
  await agent.getByText('With Scout.', { exact: true }).waitFor({ state: 'attached' });
  assert.equal(await agent.getByRole('img', { name: 'Codex' }).count(), 0);
  await ordinary.hover();
  const unread = ordinary.getByRole('img', { name: 'Unread messages' });
  await unread.waitFor();
  assert(await unread.evaluate((el) => el.parentElement?.lastElementChild === el));
});

test('six live answers and approvals use one stream and leave navigation responsive', async (t) => {
  const { page, link, agents, multi, checkStreams } = await dashboard(t);
  await page.locator('h1 [aria-label="Gemini CLI"] img').waitFor();
  const first = await multi();
  await first.locator('h1 [aria-label="Gemini CLI"] img').waitFor();
  checkStreams();
  await quick(link('agents'), agents);
  await quick(
    page.getByRole('link', { name: 'Activity', exact: true }),
    page.getByRole('heading', { name: 'No tasks yet' })
  );
  await quick(link('usage'), page.getByRole('heading', { name: 'Reported tokens' }));
  await quick(link('settings'), page.getByText('Study on', { exact: true }));
});

test('only visible cards reserve views when dropping a chat into a 2×2 grid', async (t) => {
  const { page, multi } = await dashboard(t);
  const order = chats.slice();
  [order[0], order[4]] = [order[4], order[0]];
  await multi(order);
  await page.getByRole('button', { name: '4 chats', exact: true }).click();
  const tiles = page.locator('.board > .tile:visible');
  assert.equal(await tiles.count(), 4);
  const row = page.locator('.chat-row:has(a[href="/chats/plant0"])');
  async function drop(index: number) {
    const transfer = await page.evaluateHandle(() => new DataTransfer());
    await row.dispatchEvent('dragstart', { dataTransfer: transfer });
    await tiles.nth(index).dispatchEvent('dragover', { dataTransfer: transfer });
    await tiles.nth(index).dispatchEvent('drop', { dataTransfer: transfer });
    await row.dispatchEvent('dragend', { dataTransfer: transfer });
    await transfer.dispose();
  }
  await drop(1);
  await tiles.nth(1).getByText('Checking plant0').first().waitFor();
  await tiles.nth(1).getByRole('button', { name: 'View · Chat' }).waitFor();
  await drop(2);
  await tiles.nth(2).getByRole('button', { name: 'View · Team' }).waitFor();
  await page.getByRole('button', { name: '6 chats', exact: true }).click();
  await tiles.nth(4).getByText('Checking plant0').first().waitFor();
});

test('Command K opens chats in the selected pane, even when another pane has that chat', async (t) => {
  const { page, multi } = await dashboard(t);
  await multi();
  const tiles = page.locator('.board > .tile:visible');
  const target = tiles.nth(2);
  const search = page.locator('input[aria-controls="palette-results"]');
  async function pick(title: string) {
    await page.keyboard.press('Meta+k');
    await search.fill(title);
    await search.press('Enter');
    await search.waitFor({ state: 'hidden' });
  }

  await page.getByRole('button', { name: '4 chats', exact: true }).click();
  await target.getByRole('button', { name: 'Remove from grid' }).click();
  await target.getByRole('button', { name: 'Open a chat from the sidebar here' }).click();
  await pick('Mint');
  await target.getByText('Checking plant4').first().waitFor();
  assert.equal(await target.getAttribute('data-current'), '');
  await tiles.first().getByText('Checking plant0').first().waitFor();

  await pick('Basil');
  await target.getByRole('button', { name: 'View · Team' }).waitFor();
  await tiles.first().getByRole('button', { name: 'View · Chat' }).waitFor();
  assert.equal(await target.getAttribute('data-current'), '');
  await pick('Rosemary');
  await target.getByText('Checking plant2').first().waitFor();
  await page.getByRole('button', { name: '6 chats', exact: true }).click();
  await tiles.nth(4).getByText('Checking plant4').first().waitFor();

  // Selecting an empty pane leaves the previous chat in the URL.
  const empty = tiles.nth(5);
  await empty.getByRole('button', { name: 'Remove from grid' }).click();
  await tiles.first().getByText('Checking plant0').first().click();
  await empty.getByRole('button', { name: 'Open a chat from the sidebar here' }).click();
  assert.equal(new URL(page.url()).pathname, '/chats/plant0');
  await pick('Basil');
  await empty.getByRole('button', { name: 'View · Team' }).waitFor();
  assert.equal(await empty.getAttribute('data-current'), '');

  await page.getByRole('button', { name: 'Exit Multi Chat' }).click();
  await pick('Dill');
  await page.waitForURL('**/chats/plant3');
  await page.getByText('Checking plant3').first().waitFor();
});

test('long project lists scroll between search and the project actions', async (t) => {
  const { page, multi } = await dashboard(t);
  const tile = await multi();
  await tile.getByRole('button', { name: 'Attach project', exact: true }).click();
  const picker = page.getByRole('dialog', { name: 'Choose a project' });
  const search = picker.getByRole('searchbox');
  const create = picker.getByRole('button', { name: 'New project' });
  const open = picker.getByRole('button', { name: 'Open folder' });
  const last = picker.getByText('Garden 69', { exact: true });
  await last.waitFor();
  for (const height of [1800, 480]) {
    await page.setViewportSize({ width: 1920, height });
    await picker.getByText('Garden 0', { exact: true }).scrollIntoViewIfNeeded();
    const controls = () => Promise.all([search, open, create].map((el) => el.boundingBox()));
    const before = await controls();
    assert(before.every((box) => box && box.y >= 0 && box.y + box.height <= height));
    await last.scrollIntoViewIfNeeded();
    assert.deepEqual(await controls(), before);
    const row = await last.boundingBox();
    assert(row && row.y > before[0]!.y && row.y + row.height < before[2]!.y);
  }
  await search.fill('Garden 69');
  assert.equal(await picker.getByText(/^Garden [0-9]+$/).count(), 1);
  await create.click();
  await page.getByRole('button', { name: 'All projects' }).click();
  await open.click();
  await page.getByRole('dialog', { name: 'Open an existing folder' }).waitFor();
});

test('Stop team stays usable while its task is stalled', async (t) => {
  const { page, multi, actions } = await dashboard(t);
  const tile = await multi();
  const team = teams[1];
  await tile
    .getByRole('article', { name: 'Workflow · ' + team.title })
    .getByRole('link')
    .click();
  await tile.getByText('Loading task…').waitFor();
  const stop = tile.getByRole('button', { name: 'Stop team', exact: true });
  const confirm = page.getByRole('alertdialog', { name: 'Stop this team?' });
  await quick(stop, confirm.getByText(team.title, { exact: true }));
  await page.keyboard.press('Escape');
  await confirm.waitFor({ state: 'hidden', timeout: 2000 });
  assert.deepEqual(actions, []);
  const submit = confirm.getByRole('button', { name: 'Stop team' });
  const expected = { action: 'stop_run', id: team.id };
  await quick(stop, confirm.getByText(team.title, { exact: true }));
  await quick(
    submit,
    page.getByText('Couldn’t confirm the stop. Check the team and try again.', { exact: true })
  );
  assert.deepEqual(actions, [expected]);
  // A missing acknowledgement allows another attempt even after the task times out.
  const alert = tile.getByRole('alert').filter({ hasText: 'Couldn’t load this task.' });
  await alert.getByRole('button', { name: 'Reload' }).waitFor({ timeout: 18000 });
  await quick(stop, confirm.getByText(team.title, { exact: true }));
  await quick(submit, tile.getByRole('button', { name: 'Stopped', exact: true }));
  assert.deepEqual(actions, [expected, expected]);
});

test('a stalled Agents library times out and Reload recovers', async (t) => {
  const { page, link, agents, stall } = await dashboard(t);
  stall(true);
  await link('agents').click();
  const spinner = page.getByRole('img', { name: 'Loading your team' });
  await spinner.waitFor();
  const alert = page.getByRole('alert').filter({ hasText: 'Couldn’t load your team.' });
  await alert.waitFor({ timeout: 18000 });
  assert.equal(await spinner.count(), 0);
  stall(false);
  await quick(alert.getByRole('button', { name: 'Reload' }), agents);
});
