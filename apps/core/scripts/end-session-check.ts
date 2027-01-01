// Exercise End Work Session keyboard traversal, Escape with open drawer,
// focus restoration from both entry points, and refresh-race protection in Chromium.
import { chromium } from 'playwright-core';
import { build } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import tailwind from '@tailwindcss/vite';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const root = fileURLToPath(new URL('../', import.meta.url));
const fixture = `
  <script>
    import { setContext } from 'svelte';
    import Icon from './src/lib/ui/Icon.svelte';
    import WorkSession from './src/lib/chats/WorkSession.svelte';
    import WorkspaceTools from './src/lib/chats/WorkspaceTools.svelte';
    import { reviewKey } from './src/lib/chats/diff-review.ts';

    setContext(reviewKey, () => {});

    const cleanCounts = { staged: 0, unstaged: 0 };
    function makeSession(overrides = {}) {
      return {
        id: 'fixture-session-1',
        isolated: true,
        folder: '~/Uuli Worktrees/harbor-notes-a1b2c3',
        branch: 'feat/end-session-review',
        ends: new Date(Date.now() + 6 * 60 * 60_000).toISOString(),
        commandsFine: true,
        checks: [],
        commitsFine: null,
        fetchesFine: null,
        fetches: true,
        commands: true,
        files: [],
        review: 'fixture-review',
        excluded: 0,
        exclusions: [],
        unavailable: false,
        blocked: false,
        ...overrides
      };
    }

    let session = $state(
      makeSession({
        cleanup: {
          token: 'trash-1',
          deleteToken: 'del-1',
          dirty: false,
          counts: cleanCounts
        },
        endReview: {
          counts: cleanCounts,
          choices: ['keep', 'trash', 'permanent']
        }
      })
    );
    let menuOpen = $state(false);
    let failNextEnding = false;
    let workSession = $state();

    window.harness = {
      failNextEnding() {
        failNextEnding = true;
      },
      backgroundRefresh() {
        // Background refresh omits cleanup and endReview for the same session.
        session = makeSession({
          id: session.id,
          ends: new Date(Date.now() + 7 * 60 * 60_000).toISOString()
        });
      },
      rotateReview() {
        session = makeSession({
          id: session.id,
          cleanup: {
            token: 'trash-2',
            deleteToken: 'del-2',
            dirty: false,
            counts: cleanCounts
          },
          endReview: {
            counts: cleanCounts,
            choices: ['keep', 'trash', 'permanent']
          }
        });
      },
      switchSession() {
        session = makeSession({ id: 'fixture-session-2' });
      }
    };

    async function read(ending = false) {
      if (ending && failNextEnding) {
        failNextEnding = false;
        return null;
      }
      return { session, offers: [], project: null };
    }
  </script>

  <div class="flex h-dvh w-full">
    <aside id="sidebar" class="relative z-30 w-56 p-4">
      <button type="button" data-testid="sidebar-btn">Sidebar button</button>
    </aside>
    <main class="flex-1 p-6">
      <WorkspaceTools
        chat="fixture-chat"
        project="harbor-notes"
        {session}
        bind:openMenu={menuOpen}
        toggleTerminal={() => {}}
      >
        <button
          type="button"
          class="flex min-h-9 w-full items-center gap-2.5 rounded-8 px-2.5"
          onclick={() => {
            menuOpen = false;
            workSession?.showDetails();
          }}
        >
          <Icon name="clock" size={16} />Session details
        </button>
        <button
          type="button"
          class="flex min-h-9 w-full items-center gap-2.5 rounded-8 px-2.5"
          onclick={() => {
            menuOpen = false;
            void workSession?.endSession();
          }}
        >
          <Icon name="stop" size={16} />End session
        </button>
      </WorkspaceTools>

      <WorkSession
        bind:this={workSession}
        chat="fixture-chat"
        {session}
        busy={false}
        answering={false}
        {read}
        post={async () => true}
      />
    </main>
  </div>
`;

const built = await build({
  root,
  configFile: false,
  resolve: {
    alias: {
      '#lib': root + 'src/lib',
      '$app/state': root + 'navigation.js',
      '$app/navigation': root + 'navigation.js'
    }
  },
  define: { __UULI_LOCAL_REVEAL_DIAGNOSTICS__: false, __UULI_VERSION__: JSON.stringify('0.0.0') },
  plugins: [
    svelte({ configFile: false }),
    tailwind(),
    {
      name: 'end-session-check',
      resolveId(id) {
        if (id === root + 'navigation.js') return id;
        if (id === '/fixture.js') return root + 'fixture.js';
        if (id === './fixture.svelte') return root + 'fixture.svelte';
      },
      load(id) {
        if (id === root + 'navigation.js')
          return 'export const page={url:new URL(location.href)},beforeNavigate=()=>{},afterNavigate=()=>{},goto=()=>{},invalidateAll=()=>{}';
        if (id === root + 'fixture.svelte') return fixture;
        if (id === root + 'fixture.js')
          return `
        import { mount } from 'svelte';
        import Fixture from './fixture.svelte';
        import './src/app.css';
        mount(Fixture, { target: document.body });
      `;
      }
    }
  ],
  build: {
    write: false,
    cssCodeSplit: false,
    rolldownOptions: { input: '/fixture.js', output: { entryFileNames: 'fixture.js' } }
  },
  logLevel: 'error'
});
assert('output' in built);
const { output } = built;

const browser = await chromium.launch({
  executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
});
try {
  const origin = 'http://127.0.0.1/';
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.setDefaultTimeout(5000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route('**/*', (route) => {
    const url = route.request().url();
    if (url === origin)
      return route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' });
    const chunk = output.find((c) => origin + c.fileName === url);
    if (chunk?.type === 'chunk')
      return route.fulfill({ contentType: 'application/javascript', body: chunk.code });
    return route.abort();
  });
  await page.goto(origin);
  const style = output.find((c) => c.fileName.endsWith('.css'));
  assert(style?.type === 'asset');
  await page.addStyleTag({ content: String(style.source) });
  await page.addScriptTag({ url: '/fixture.js', type: 'module' });

  const dropdownTrigger = page.getByRole('button', { name: 'Workspace options' });
  const confirmDialog = page.locator('dialog[role="alertdialog"]');
  const drawerDialog = page.locator('dialog:not([role="alertdialog"])');

  // 1. Failed ending review must not open the confirmation dialog.
  await page.evaluate(() =>
    (window as unknown as { harness: { failNextEnding: () => void } }).harness.failNextEnding()
  );
  await dropdownTrigger.click();
  await page.getByRole('button', { name: 'End session' }).click();
  await page.waitForTimeout(100);
  assert.equal(await confirmDialog.count(), 0);

  // 2. Entry point 1: Workspace dropdown -> End session.
  await dropdownTrigger.click();
  await page.getByRole('button', { name: 'End session' }).click();
  await confirmDialog.waitFor({ state: 'visible' });

  // Initial focus starts on Cancel inside Confirm.
  const activeText = () => page.evaluate(() => document.activeElement?.textContent?.trim() ?? '');
  const activeInsideConfirm = () =>
    page.evaluate(() => {
      const dialog = document.querySelector('dialog[role="alertdialog"]');
      return Boolean(dialog && document.activeElement && dialog.contains(document.activeElement));
    });
  assert.equal(await activeText(), 'Cancel');

  // Tab and Shift+Tab trap focus strictly inside Confirm across full cycles.
  const focusableCount = await confirmDialog.evaluate(
    (dialog) =>
      dialog.querySelectorAll(
        'button:not([disabled]), input:not([disabled]), a[href], select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"]):not([disabled])'
      ).length
  );
  assert(focusableCount >= 5, 'expected Keep, Trash, Delete Permanently, Cancel, and Confirm');

  const forwardVisited: string[] = [];
  for (let i = 0; i < focusableCount + 2; i++) {
    await page.keyboard.press('Tab');
    assert.equal(await activeInsideConfirm(), true, 'Tab escaped Confirm dialog');
    forwardVisited.push(await activeText());
  }
  assert(forwardVisited.includes('Keep'), 'Tab cycle should reach Keep');
  assert(forwardVisited.includes('Cancel'), 'Tab cycle should wrap back to Cancel');

  for (let i = 0; i < focusableCount + 2; i++) {
    await page.keyboard.press('Shift+Tab');
    assert.equal(await activeInsideConfirm(), true, 'Shift+Tab escaped Confirm dialog');
  }

  // Background refresh preserves snapshot and destructive choice.
  await confirmDialog.getByRole('button', { name: /Move to / }).click();
  assert.equal(
    await confirmDialog.getByRole('button', { name: /Move to / }).getAttribute('aria-pressed'),
    'true'
  );
  await page.evaluate(() =>
    (
      window as unknown as { harness: { backgroundRefresh: () => void } }
    ).harness.backgroundRefresh()
  );
  await page.waitForTimeout(50);
  assert.equal(await confirmDialog.isVisible(), true);
  assert.equal(
    await confirmDialog.getByRole('button', { name: /Move to / }).getAttribute('aria-pressed'),
    'true'
  );

  // Changed ending review (rotated tokens) resets destructive choice back to Keep.
  await page.evaluate(() =>
    (window as unknown as { harness: { rotateReview: () => void } }).harness.rotateReview()
  );
  await page.waitForTimeout(50);
  assert.equal(
    await confirmDialog
      .getByRole('button', { name: 'Keep', exact: true })
      .getAttribute('aria-pressed'),
    'true'
  );

  // Escape closes Confirm and restores focus to the Workspace dropdown trigger.
  await page.keyboard.press('Escape');
  await confirmDialog.waitFor({ state: 'detached' });
  const triggerFocused = await dropdownTrigger.evaluate((el) => document.activeElement === el);
  assert.equal(triggerFocused, true, 'Focus should restore to Workspace options dropdown trigger');

  // 3. Entry point 2: Session details drawer -> End session footer button.
  await dropdownTrigger.click();
  await page.getByRole('button', { name: 'Session details' }).click();
  await drawerDialog.waitFor({ state: 'visible' });

  const drawerEndButton = drawerDialog.getByRole('button', { name: 'End session' });
  await drawerEndButton.focus();
  await page.keyboard.press('Enter');
  await confirmDialog.waitFor({ state: 'visible' });
  assert.equal(await activeText(), 'Cancel');

  // Tab and Shift+Tab stay trapped inside Confirm while Drawer is behind it.
  await page.keyboard.press('Tab');
  assert.equal(await activeInsideConfirm(), true);
  await page.keyboard.press('Shift+Tab');
  assert.equal(await activeInsideConfirm(), true);

  // Escape closes ONLY Confirm, leaves Drawer open, and restores focus to Drawer's End session button.
  await page.keyboard.press('Escape');
  await confirmDialog.waitFor({ state: 'detached' });
  assert.equal(await drawerDialog.evaluate((el: HTMLDialogElement) => el.open), true);
  const drawerEndFocused = await drawerEndButton.evaluate((el) => document.activeElement === el);
  assert.equal(
    drawerEndFocused,
    true,
    'Focus should restore to End session button inside Session details drawer'
  );

  // 4. Session change invalidates and closes an open Confirm dialog.
  await drawerEndButton.click();
  await confirmDialog.waitFor({ state: 'visible' });
  await confirmDialog.getByRole('button', { name: 'Delete Permanently' }).click();
  await page.evaluate(() =>
    (window as unknown as { harness: { switchSession: () => void } }).harness.switchSession()
  );
  await confirmDialog.waitFor({ state: 'detached' });

  assert.deepEqual(errors, [], 'Expected zero page errors');
  console.log('end-session-check passed');
} finally {
  await browser.close();
}
