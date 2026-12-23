// Exercise the packaged desktop window. Never attach to the ordinary app or
// use the person's browser, AI settings, history, clipboard or microphone.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import { writeStep } from '../../core/src/lib/server/organize/apply.ts';
import { SAMPLE_PORT, checkSamplePort, clearSample, sampleProfile } from './windows-sample.mjs';

const origin = 'http://127.0.0.1:' + SAMPLE_PORT;
const windows = [
  ['/home', /Search the garden club sample/],
  ['/list', 'Tasks'],
  ['/agents', 'Start with an agent'],
  ['/agents?tab=workflows', 'Workflows'],
  ['/agents?tab=connections', 'Connections'],
  ['/agents?tab=activity', 'Activity'],
  ['/today', 'Your day so far'],
  ['/matters', 'What matters'],
  ['/organize', 'Organize'],
  ['/buckets', 'Your buckets'],
  ['/memory', 'Memory'],
  ['/mirror', 'The Mirror'],
  ['/defender', 'Defender'],
  ['/usage', 'Token usage'],
  ['/settings#overview', 'Your settings'],
  ['/settings#memory', 'Memory & writing'],
  ['/settings#day', 'Tasks & day'],
  ['/settings#sources', 'Sources & folders'],
  ['/settings#connect', 'AI providers'],
  ['/settings#actions', 'Actions & permissions'],
  ['/settings#voice', 'Voice & desktop'],
  ['/settings#privacy', 'Privacy & data'],
  ['/settings#activity', 'Activity & undo'],
  ['/settings#help', 'Help & support']
];

async function attached(app, profile) {
  // Only the new, disposable WebView2 user data directory can supply the port.
  const files = ['EBWebView', ''].map((sub) => join(profile, sub, 'DevToolsActivePort'));
  for (let n = 0; n < 250; n++) {
    assert.equal(app.exitCode, null, 'Sample quit during startup');
    const file = files.find((f) => existsSync(f));
    if (file) {
      const [port, path] = readFileSync(file, 'utf8').trim().split(/\r?\n/);
      if (/^\d{3,5}$/.test(port) && /^\/devtools\/browser\/[0-9a-f-]+$/i.test(path)) {
        // Preserve Windows font, contrast, motion and System theme preferences.
        return chromium.connectOverCDP('ws://127.0.0.1:' + port + path, { noDefaults: true });
      }
    }
    await wait(250);
  }
  throw Error('The test WebView2 profile did not start.');
}

async function mainWindow(browser) {
  for (let n = 0; n < 240; n++) {
    const tabs = browser.contexts().flatMap((context) => context.pages());
    const page = tabs.find((p) => p.url().startsWith(origin + '/'));
    if (page) return page;
    await wait(300);
  }
  throw Error('Could not find the Windows sample.');
}

// Resize the disposable Windows frame itself. A WebView viewport override
// would leave blank space in the window and mask native resize failures.
async function sizeWindow(app, page, width, height) {
  assert.equal(app.exitCode, null);
  assert(Number.isSafeInteger(app.pid) && app.pid > 0);
  const command = `
$ErrorActionPreference = 'Stop'
$app = Get-Process -Id ${app.pid}
if ($app.ProcessName -ne 'uuli' -or $app.MainWindowTitle -ne 'Uuli | Garden club sample') {
  throw 'Expected the temporary garden window'
}
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public class TestWindow {
  public struct Rect { public int left, top, right, bottom; }
  [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr c);
  [DllImport("user32.dll")] public static extern int GetDpiForWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out Rect r);
  [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr h, out Rect r);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int mode);
  [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr h);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr z, int x, int y, int w, int size, int flags);
}
'@
[void][TestWindow]::SetThreadDpiAwarenessContext([IntPtr](-4))
$h = $app.MainWindowHandle
$client = New-Object TestWindow+Rect
$frame = New-Object TestWindow+Rect
[void][TestWindow]::ShowWindow($h, ${width ? 9 : 3})
if (${width ?? 0}) {
  if (![TestWindow]::GetWindowRect($h, [ref]$frame) -or ![TestWindow]::GetClientRect($h, [ref]$client)) {
    throw 'Could not measure the garden window'
  }
  $scale = [TestWindow]::GetDpiForWindow($h) / 96
  $w = $frame.right - $frame.left - $client.right + [math]::Round(${width ?? 0} * $scale)
  $size = $frame.bottom - $frame.top - $client.bottom + [math]::Round(${height ?? 0} * $scale)
  # The sample has no floating window. Only for its panel route allow
  # the disposable frame to go below the dashboard's minimum size.
  $flags = 0x16
  if (${width ?? 0} -eq 360) { $flags = $flags -bor 0x400 }
  if (![TestWindow]::SetWindowPos($h, [IntPtr]::Zero, 0, 0, $w, $size, $flags)) {
    throw 'Could not resize the garden window'
  }
}
if (![TestWindow]::GetClientRect($h, [ref]$client)) { throw 'No client area' }
@([int][TestWindow]::IsZoomed($h), $client.right, $client.bottom) -join ' '
`;
  const result = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', command],
    {
      encoding: 'utf8',
      timeout: 30000,
      windowsHide: true
    }
  );
  assert.equal(result.status, 0, result.error?.message || result.stderr);
  const [maximized, x, y] = result.stdout.trim().split(/\s+/).map(Number);
  assert.equal(maximized, width ? 0 : 1);
  await page.waitForFunction(
    ([w, h]) =>
      Math.abs(innerWidth * devicePixelRatio - w) <= 2 &&
      Math.abs(innerHeight * devicePixelRatio - h) <= 2,
    [x, y]
  );
  if (width) {
    const size = await page.evaluate(() => [innerWidth, innerHeight]);
    assert.deepEqual(size, [width, height]);
  }
  console.log(maximized ? 'Maximized' : 'Resized', x, y);
}

async function exercise(app, page, shots, draftFile) {
  page.setDefaultTimeout(18000);
  const button = (name) => page.getByRole('button', { name, exact: true });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.name));
  page.on('response', (response) => {
    if (response.status() >= 500 && response.url().startsWith(origin + '/'))
      errors.push('HTTP ' + response.status());
  });
  const check = async (name) => {
    assert.equal(new URL(page.url()).origin, origin);
    await page.evaluate(() => document.fonts.ready.then(() => {}));
    const issues = await page.evaluate(() => {
      const result = [];
      if (document.documentElement.scrollWidth > innerWidth) result.push('page too wide');
      const words = document.body.innerText;
      if (
        /\b(?:Mac|macOS|iMessage|Spotlight|Finder|Keychain)\b|[⌘⌥]|\[object Object\]/i.test(words)
      )
        result.push('incorrect platform text or placeholder');
      if (document.querySelector('#sidebar')) {
        const build = document.querySelector('#sidebar [data-build-label]');
        if (
          !build ||
          !/Uuli\s+Windows\s+(?:Beta\s+\()?\d+\.\d+\.\d+/.test(build.innerText) ||
          build.getBoundingClientRect().bottom > innerHeight
        )
          result.push('missing or clipped Windows build label');
        const horizon = document.querySelector('.horizon');
        if (
          horizon?.querySelectorAll('svg path').length !== 4 ||
          getComputedStyle(horizon).pointerEvents !== 'none'
        )
          result.push('missing or interactive landscape');
        if (document.querySelector('#sidebar a[href="/make"]')) result.push('retired Make link');
        const settings = document.querySelector('#sidebar nav[aria-label="Settings"]');
        if (settings && settings.scrollHeight > settings.clientHeight + 1)
          result.push('settings links below the fold');
        const tabs = document.querySelector('#sidebar [aria-label="Sidebar view"]');
        const start = document.querySelector('#sidebar button[aria-label^="New chat"]');
        if (
          tabs &&
          start &&
          start.getBoundingClientRect().bottom > tabs.getBoundingClientRect().top
        )
          result.push('New chat overlaps Chats and Runs');
        const logo = document.querySelector('#sidebar .rail [aria-label="Uuli, home"]');
        if (logo && start && matchMedia('(min-width: 40rem)').matches) {
          const center = (element) => {
            const rect = element.getBoundingClientRect();
            return rect.top + rect.height / 2;
          };
          const banner = document.querySelector('.dev-flag');
          if (
            banner &&
            (start.getBoundingClientRect().top >= banner.getBoundingClientRect().bottom ||
              start.getBoundingClientRect().right > banner.getBoundingClientRect().left)
          )
            result.push('The sample banner displaced or covered New chat');
          if (Math.abs(center(logo) - center(start)) > 2)
            result.push('Shortcut rail starts below New chat');
        }
      }
      for (const e of document.querySelectorAll(
        'button, a, input, textarea, img, [aria-current="page"]'
      )) {
        const r = e.getBoundingClientRect();
        if (!r.width || !r.height || e.closest('[hidden], [inert], .sr-only')) continue;
        if (r.left < -4 || r.right > innerWidth + 4) result.push('control outside the window');
        if (e instanceof HTMLImageElement && e.complete && !e.naturalWidth)
          result.push('broken image');
        if (e.matches('#sidebar .rail :is(a, button)')) {
          const bounds = e.closest('.rail').getBoundingClientRect();
          if (r.top < bounds.top - 1 || r.bottom > bounds.bottom + 1 || r.bottom > innerHeight + 1)
            result.push('rail control clipped');
        }
      }
      return result;
    });
    if (shots)
      await page.screenshot({
        path: join(shots, name + '.png'),
        animations: 'disabled',
        scale: 'css'
      });
    assert.deepEqual([...new Set([...errors, ...issues])], [], name);
    console.log('Checked', name);
  };

  await button('Start sample').waitFor({ timeout: 75000 });
  const sample = await page.evaluate(
    async () => (await (await fetch('/api/platform')).json()).sample
  );
  assert.equal(sample, true, 'Refusing to interact with a regular profile.');
  await sizeWindow(app, page);
  await check('maximized');
  await sizeWindow(app, page, 860, 620);
  // A missing desktop grant otherwise leaves the Windows frame in the system theme.
  await page.evaluate(() =>
    window.__TAURI_INTERNALS__.invoke('set_appearance', { choice: 'system' })
  );
  await check('welcome');
  await button('Start sample').click();
  const alerts = page.getByRole('switch', { name: 'Read chat app alerts', exact: true });
  const go = button('Go, read my computer');
  await go.waitFor();
  assert.equal(await alerts.getAttribute('aria-checked'), 'false');
  await check('alerts');
  await alerts.click();
  await button('Customize what Uuli touches').click();
  await page.getByRole('heading', { name: 'Choose what Uuli reads' }).waitFor();
  const sources = page.getByRole('switch', { name: 'Chat app alerts', exact: true });
  assert.equal(await sources.getAttribute('aria-checked'), 'true');
  assert.equal(await page.getByRole('switch', { name: /calendar|mail|note my day/i }).count(), 0);
  await check('customize');
  await page
    .getByRole('navigation', { name: 'Getting started' })
    .getByRole('button', { name: 'Back' })
    .click();
  await go.waitFor();
  assert.equal(await alerts.getAttribute('aria-checked'), 'true');
  await page.getByText(/Uuli will read .*chat app alerts/).waitFor();
  await check('read');
  await go.click();
  await button('Read it').waitFor({ timeout: 120000 });
  const claims = await page.evaluate(async () => {
    const { reveal } = await (await fetch('/api/reveal')).json();
    return reveal?.generatedBy === 'local' && reveal.observations.map((o) => o.claim).join(' ');
  });
  assert.match(claims, /5 files in 3 folders/);
  assert.match(claims, /Microsoft Edge history shows 6 active minutes/);
  assert.match(claims, /2 alerts from 2 chat apps/);
  await check('reveal-ready');
  await button('Read it').click();
  await button('Pause').click();
  await button('Replay from the start').waitFor();
  await check('reveal-paused');
  await page.keyboard.press('Escape');
  await page.waitForURL(origin + '/home');
  await page.keyboard.press('Control+k');
  const search = page.getByPlaceholder('Find, ask, or jump to a screen');
  await search.fill('garden');
  const gardenFile = page.getByText('Café Garden Project.txt', { exact: true }).first();
  await gardenFile.waitFor();
  await check('local-search');
  await gardenFile.click();
  await button('Show in File Explorer').waitFor();
  await check('file-preview');
  await page.getByRole('dialog').getByRole('button', { name: 'Back', exact: true }).click();
  await page.keyboard.press('Escape');
  await search.waitFor({ state: 'hidden' });

  // A saved piece opens directly from search. Edit the actual file, then
  // check that Undo restores every byte in the disposable profile.
  const original = readFileSync(draftFile);
  await page.keyboard.press('Control+k');
  await search.fill('Volunteer rota');
  await page.getByText('Volunteer rota.md', { exact: true }).first().click();
  await page.waitForURL(origin + '/drafts/*');
  const draftPath = new URL(page.url()).pathname;
  await page.getByRole('heading', { name: 'Volunteer rota', exact: true }).waitFor();
  await button('Edit').click();
  const piece = page.getByRole('textbox', { name: 'The piece' });
  await piece.fill('Water the seedlings each Tuesday.');
  await check('draft-edit');
  await button('Save changes').click();
  await button('Undo edit').waitFor();
  assert.match(readFileSync(draftFile, 'utf8'), /each Tuesday/);
  await page.reload();
  await page.getByText('Water the seedlings each Tuesday.', { exact: true }).waitFor();
  await button('Undo edit').click();
  await page.getByText('Water the seedlings each Monday.', { exact: true }).waitFor();
  assert.deepEqual(readFileSync(draftFile), original);
  await check('draft-restored');

  const rail = page.getByRole('navigation', { name: 'Uuli shortcuts' });
  await rail.getByRole('button', { name: 'More', exact: true }).click();
  const more = page.getByRole('menu');
  await more.getByText('Your computer', { exact: true }).waitFor();
  assert.equal(await more.getByRole('menuitem', { name: 'People' }).count(), 0);
  await check('more');
  await more.getByRole('menuitem', { name: 'Memory', exact: true }).click();
  await page.waitForURL(origin + '/memory');
  await rail.getByRole('link', { name: 'Connections' }).click();
  await page.waitForURL(origin + '/agents?tab=connections');
  await page.getByText(/Windows connects to remote MCP servers/).waitFor();
  await page.getByRole('heading', { name: 'No accounts yet' }).waitFor();
  const views = page.getByRole('group', { name: 'Sidebar view' });
  await views.getByRole('button', { name: 'Runs' }).click();
  assert.equal(await button('Runs').getAttribute('aria-pressed'), 'true');
  await check('runs');
  await views.getByRole('button', { name: 'Chats' }).click();
  await button('New folder').click();
  const name = page.getByPlaceholder('Folder name', { exact: true });
  await name.fill('Garden projects');
  await name.press('Enter');
  const shield = button('Folder access for Garden projects');
  await shield.click();
  await page
    .getByText(/Folder connections/)
    .first()
    .waitFor();
  assert.equal(
    await page
      .locator('#sidebar')
      .getByText(/Developer Mode/)
      .count(),
    0
  );
  await check('folder-access');
  await shield.click();
  await button('More for the folder Garden projects').click();
  await page.getByRole('menuitem', { name: 'Settings…', exact: true }).click();
  await page.waitForURL(origin + '/folders/*');
  await page.getByRole('heading', { name: 'Garden projects', exact: true }).waitFor();
  // Wait for account discovery so this also catches a stalled or failed request.
  await page.getByText('Add an account in Manage accounts to give this folder access.').waitFor();
  assert.equal(await page.getByText('Developer Mode', { exact: true }).count(), 0);
  await check('folder-settings');

  const visit = async (path) => {
    await page.goto(origin + path, { waitUntil: 'domcontentloaded' });
    await page.getByText('Garden club sample · Cleared on close').waitFor();
  };
  await visit('/list');
  const task = 'Prepare the seed trays';
  await button('Add task').click();
  await page.getByPlaceholder('Return the library books').fill(task);
  await page
    .locator('form')
    .filter({ has: page.getByPlaceholder('Return the library books') })
    .getByRole('button', { name: 'Add task' })
    .click();
  const tick = button('Done: ' + task);
  // The narrow layout opens the detail pane after an addition.
  await button('Mark done').waitFor();
  await check('task-detail');
  await visit('/list');
  await tick.click();
  await button('Undo').click();
  await tick.waitFor();
  await check('task-restored');

  await page.keyboard.press('Control+n');
  const newChat = page.getByRole('menuitem', { name: /^New chat\b/ });
  await newChat.waitFor();
  await check('chat-menu');
  await newChat.click();
  await page.getByRole('heading', { name: 'Try a draft' }).waitFor();
  const editor = page.getByRole('textbox', { name: 'Message Uuli' });
  const draft = 'Bring a watering can to the garden.';
  await editor.fill(draft);
  assert(await button('Send').isDisabled());
  await editor.press('Enter');
  await wait(350);
  assert.equal(await editor.inputValue(), draft);
  await editor.fill('');
  await page.getByText(/The garden sample keeps this as a draft/).waitFor({ state: 'hidden' });
  await check('conversation');
  await visit('/people');
  await page.getByRole('heading', { name: 'Your people', exact: true }).waitFor();
  await check('people-unavailable');
  await visit('/home/voice');
  await page.getByRole('heading', { name: 'Voice & desktop', exact: true }).waitFor();
  assert.equal(new URL(page.url()).pathname, '/settings');
  await check('voice-redirect');
  const sidebar = page.getByRole('separator', { name: 'Resize the sidebar' });
  for (const [width, height, mode] of [
    [860, 620, 'Light'],
    [1280, 820, 'Dark']
  ]) {
    await sizeWindow(app, page, width, height);
    await visit('/settings#overview');
    await page.getByText(mode, { exact: true }).first().click();
    await page.waitForFunction(
      (value) => document.documentElement.dataset.appearance === value,
      mode.toLowerCase()
    );
    for (const [path, title] of [...windows, [draftPath, 'Volunteer rota']]) {
      await visit(path);
      if (path === '/home') await button(title).waitFor();
      else await page.getByRole('heading', { name: title, exact: true }).first().waitFor();
      // Allow the local lists and fonts to settle after the route's first paint.
      await wait(420);
      if (path === '/settings#day') {
        for (const name of ['Note my day', 'Note window titles', 'Let my AI sort what Uuli flags'])
          assert(await page.getByRole('switch', { name, exact: true }).isDisabled(), name);
      } else if (path === '/today') {
        assert.equal(await button('Tell me about my day').count(), 0);
        assert.equal(await page.getByText('Note window titles?', { exact: true }).count(), 0);
      } else if (path === '/agents?tab=connections') {
        await page.getByRole('heading', { name: 'No accounts yet' }).waitFor();
        assert(await button('Add connection').isDisabled());
      } else if (path === '/settings#connect') {
        assert.equal(await button('Leave Private mode').count(), 0);
      } else if (path === '/settings#voice') {
        await page.getByText(/Only regular Uuli uses the Ctrl\+Alt\+U shortcut/).waitFor();
        assert.equal(await page.locator('#elevenlabs input[type="password"]').count(), 0);
      }
      await check(mode.toLowerCase() + (path === draftPath ? '-draft' : path.replace(/\W+/g, '-')));
    }
  }
  await sizeWindow(app, page, 860, 620);
  await visit('/agents?tab=connections');
  await page.getByRole('heading', { name: 'No accounts yet' }).waitFor();
  await sidebar.press('End');
  await page.waitForFunction(() => document.querySelector('#sidebar')?.clientWidth === 430);
  await check('wide-sidebar');
  await sidebar.dblclick();

  // Delay a response in this window only. A reply from a different selection
  // cannot belong in a newly opened editor.
  const context = (selection) =>
    '#c=' + Buffer.from(JSON.stringify({ app: 'Garden', selection })).toString('base64url');
  await visit('/panel' + context('Old selection'));
  await sizeWindow(app, page, 360, 420);
  let finish;
  const gate = new Promise((resolve) => {
    finish = resolve;
  });
  await page.route(
    '**/api/overlay',
    async (route) => {
      await gate;
      await route.fulfill({ json: { text: 'Old draft' } }).catch(() => {});
    },
    { times: 1 }
  );
  const sent = page.waitForRequest('**/api/overlay');
  await button('Draft a reply').click();
  await sent;
  await page.evaluate((hash) => {
    location.hash = hash;
  }, context('New selection'));
  await page.getByText('New selection', { exact: true }).waitFor();
  finish();
  await wait(500);
  assert.equal(await page.getByText('Old draft', { exact: true }).count(), 0);
  assert.equal(await page.getByLabel('The draft').count(), 0);
  assert(await button('Draft a reply').isEnabled());
  await button('Remember this').click();
  await page.getByText('Uuli will remember that. It is on your list.').waitFor();
  await check('new-selection');
}

async function run() {
  if (process.platform !== 'win32' || !process.env.LOCALAPPDATA)
    throw Error('Run on Windows with the preview installed.');
  const [path] = process.argv.slice(2).filter((arg) => arg !== '--screenshots');
  const exe = path ? resolve(path) : join(process.env.LOCALAPPDATA, 'Uuli', 'uuli.exe');
  assert.equal(basename(exe).toLowerCase(), 'uuli.exe');
  for (const file of [
    exe,
    join(dirname(exe), 'node.exe'),
    join(dirname(exe), 'server/apps/core/build/index.js')
  ])
    assert(existsSync(file), 'Install the Windows preview or specify the bundled uuli.exe.');
  await checkSamplePort();
  const shots = process.argv.includes('--screenshots')
    ? mkdtempSync(join(tmpdir(), 'uuli-ui-check-'))
    : null;
  if (shots) console.log('Fictional sample screenshots in', shots);
  const root = mkdtempSync(join(tmpdir(), 'uuli-garden-'));
  let app, browser;
  try {
    const env = sampleProfile(root);
    const { file } = await writeStep(
      {
        title: 'Volunteer rota',
        dir: join(env.UULI_HOME, 'Drafts'),
        name: 'Volunteer rota.md',
        text: '# Volunteer rota\n\nWater the seedlings each Monday.\n'
      },
      join(env.UULI_HOME, 'organize', 'journal.jsonl')
    );
    env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS =
      '--remote-debugging-port=0 --remote-debugging-address=127.0.0.1 --mute-audio --disable-backgrounding-occluded-windows --disable-background-timer-throttling';
    app = spawn(exe, [], { cwd: dirname(exe), env, stdio: 'ignore' });
    await new Promise((ok, fail) => app.once('error', fail).once('spawn', ok));
    browser = await attached(app, env.WEBVIEW2_USER_DATA_FOLDER);
    const page = await mainWindow(browser);
    try {
      await exercise(app, page, shots, file);
    } catch (error) {
      if (
        shots &&
        new URL(page.url()).origin === origin &&
        (await page.locator('.dev-flag').filter({ hasText: 'Garden club sample' }).isVisible())
      )
        await page.screenshot({ path: join(shots, 'failed.png'), scale: 'css' }).catch(() => {});
      throw error;
    }
  } finally {
    await browser?.close().catch(() => {});
    if (app?.pid && app.exitCode === null && !app.signalCode) {
      // Only this sample process. A regular Uuli window would minimise to the tray.
      spawnSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          '[void](Get-Process -Id ' + app.pid + ' -ErrorAction Stop).CloseMainWindow()'
        ],
        { windowsHide: true, timeout: 12000, stdio: 'ignore' }
      );
      for (let n = 0; n < 70 && app.exitCode === null && !app.signalCode; n++) await wait(200);
      if (app.exitCode === null && !app.signalCode) {
        app.kill();
        for (let n = 0; n < 30 && app.exitCode === null && !app.signalCode; n++) await wait(100);
      }
    }
    clearSample(root);
  }
  assert.equal(app.exitCode, 0, 'Sample did not close normally.');
  assert(!existsSync(root), 'The disposable profile was not cleared.');
  console.log('Windows desktop checks passed. Sample closed and cleared.');
}
await run();
