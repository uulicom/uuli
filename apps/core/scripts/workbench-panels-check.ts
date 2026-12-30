// Exercise the same components with invented files and no real Git or network access.
import { chromium } from 'playwright-core';
import { build } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import tailwind from '@tailwindcss/vite';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const root = fileURLToPath(new URL('../', import.meta.url));
const fixture = `
  <script>
    import PreviewPanel from './src/lib/chats/PreviewPanel.svelte';
    import TerminalPane from './src/lib/chats/TerminalPane.svelte';
    import CommitComposer from './src/lib/chats/CommitComposer.svelte';
    import { PreviewTabs, setPreviewTabs } from './src/lib/chats/preview-tabs.svelte.ts';
    const tabs=new PreviewTabs();
    setPreviewTabs(tabs);
    tabs.showRight('preview');
    let session=$state({id:'garden',review:'one',branch:'features',files:['sun.txt'],excluded:1,exclusions:[{selectable:true,reason:'Earlier edits',paths:['shade.txt']}]});
    let post=$state('');
    let attached=$state(false);
    let polling=$state(true);
    const tab={ptyId:'test',title:'Terminal',cols:80,rows:18,alive:true};
    const client={
      async resize(){},
      async attach(id,since) {
        document.body.dataset.reads=(document.body.dataset.reads || '')+since+',';
        if (since===0) return {data:btoa('Test'),next:4,exitCode:null};
        // Simulate a pending attach losing authorization as the focused chat changes.
        if (!document.body.dataset.rejected) {
          return await new Promise((_,reject)=>window.rejectRead=()=>{
            document.body.dataset.rejected='true';
            reject(new Error('Not the focused chat'));
          });
        }
        return {data:'',next:4,exitCode:0};
      }
    };
    function change(){
      session.review='two';
    }
  </script>
  <button onclick={()=>attached=true}>Attach terminal</button>
  <button onclick={()=>polling=!polling}>{polling?'Pause':'Resume'}</button>
  {#if attached}
    <div class="flex h-36">
      <TerminalPane {client} {tab} {polling} active activate={()=>{}} exited={()=>document.body.dataset.exited='yes'} onInsert={()=>{}}/>
    </div>
  {/if}
  <button onclick={change}>Change review</button>
  <div class="flex gap-2">
    <div style="position:relative;inline-size:360px;block-size:560px">
      <PreviewPanel previews={tabs.active} chat="garden" local/>
    </div>
    <div style="display:flex;flex-direction:column;inline-size:360px;block-size:560px">
      <CommitComposer chat="garden" {session} busy={false} active post={async body=>{post=JSON.stringify(body);return true}} read={async()=>{}} committed={()=>{}}/>
      <output>{post}</output>
    </div>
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
      name: 'workbench-panels-check',
      resolveId(id) {
        if (id === root + 'navigation.js') return id;
        if (id === '/fixture.js') return root + 'fixture.js';
        if (id === './fixture.svelte') return root + 'fixture.svelte';
      },
      load(id) {
        if (id === root + 'navigation.js')
          return 'export const page={url:new URL(location.href)},beforeNavigate=()=>{},afterNavigate=()=>{},goto=()=>{}, invalidateAll=()=>{}';
        if (id === root + 'fixture.svelte') return fixture;
        if (id === root + 'fixture.js')
          return `
        import {mount} from 'svelte';
        import Fixture from './fixture.svelte';
        import {PreviewTabs} from './src/lib/chats/preview-tabs.svelte.ts';
        import './src/app.css';
        mount(Fixture,{target:document.body});
        window.makeTabs=()=>new PreviewTabs();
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
  const page = await browser.newPage({ viewport: { width: 1024, height: 720 } });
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
    errors.push('Unexpected request: ' + url);
    return route.abort();
  });
  await page.goto(origin);
  const style = output.find((c) => c.fileName.endsWith('.css'));
  assert(style?.type === 'asset');
  await page.addStyleTag({ content: String(style.source) });
  await page.addScriptTag({ url: '/fixture.js', type: 'module' });
  const states = await page.evaluate(() => {
    const tabs = (
      window as unknown as {
        makeTabs: () => import('#lib/chats/preview-tabs.svelte.ts').PreviewTabs;
      }
    ).makeTabs();
    tabs.showBottom('terminal');
    tabs.toggleRightSplit(1440);
    const laptop = [
      tabs.teams,
      tabs.reviewing,
      tabs.layout.right.split,
      tabs.layout.bottom.tab,
      tabs.layout.bottom.open
    ];
    tabs.toggleRightSplit(1920);
    tabs.toggleRightSplit(1920);
    tabs.show({ id: 'log', name: 'Local', log: true });
    const desktop = [tabs.teams, tabs.reviewing, tabs.layout.right.split, tabs.layout.bottom.tab];
    const second = tabs.panes[1];
    tabs.showRight('preview', second);
    tabs.openView({
      parent: 'garden',
      name: 'Plants',
      target: { chat: 'garden', session: 'day', port: 3100, token: 'one' }
    });
    tabs.showRight('preview', tabs.panes[0]);
    tabs.openView({
      parent: 'garden',
      name: 'Flowers',
      target: { chat: 'garden', session: 'day', port: 3101, token: 'two' }
    });
    if (tabs.panes[0].current?.name !== 'Flowers' || second.current?.name !== 'Plants')
      throw Error('Preview panes shared tab selection');
    tabs.closePane(tabs.panes[0]);
    if (tabs.split || tabs.active !== second || tabs.active.current?.name !== 'Plants')
      throw Error('Closing the first pane reset the second');
    tabs.multi = true;
    tabs.showRight('preview');
    const preview = [tabs.previewing, tabs.layout.bottom.open];
    tabs.showBottom('checks');
    return [laptop, desktop, preview, tabs.layout.right.open, tabs.layout.bottom.open];
  });
  assert.deepEqual(states, [
    [true, true, 'vertical', 'terminal', true],
    [true, true, 'horizontal', 'servers'],
    [true, false],
    false,
    true
  ]);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const input = page.locator('input[type=file]');
  await input.setInputFiles([
    {
      name: 'sun.svg',
      mimeType: 'image/svg+xml',
      buffer: Buffer.from(
        '<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="900"><circle cx="300" cy="300" r="200"/></svg>'
      )
    },
    {
      name: 'garden.html',
      mimeType: 'text/html',
      buffer: Buffer.from(
        '<h1>Garden</h1><img src="https://example.invalid/picture"><script>document.body.remove()</script>'
      )
    }
  ]);
  await page.getByText('Image · 1600 × 900').waitFor();
  await button('Actual size').click();
  assert.equal(await page.locator('img').evaluate((el) => el.clientWidth), 1600);
  await button('Fit').click();
  assert((await page.locator('img').evaluate((el) => el.clientWidth)) < 360);
  await button('garden.html').click();
  const frame = page.frameLocator('iframe');
  await frame.getByText('Garden').waitFor();
  assert.equal(await frame.locator('script, img[src]').count(), 0);
  await page.getByRole('combobox', { name: 'Preview width' }).click();
  await page.getByRole('option', { name: 'Mobile', exact: true }).click();
  assert.deepEqual(
    await page.locator('iframe').evaluate((el) => [el.clientWidth, el.clientHeight]),
    [390, 844]
  );
  await button('Close garden.html').click();
  await button('Fit').waitFor();
  await page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 160;
    canvas.height = 90;
    const stream = canvas.captureStream(6);
    const recorder = new MediaRecorder(stream, { mimeType: 'video/webm' });
    const data = new Promise<Blob>(
      (resolve) => (recorder.ondataavailable = (e) => resolve(e.data))
    );
    recorder.start();
    canvas.getContext('2d')!.fillRect(0, 0, 80, 45);
    await new Promise((resolve) => setTimeout(resolve, 300));
    recorder.stop();
    const files = new DataTransfer();
    files.items.add(new File([await data], 'garden.webm', { type: 'video/webm' }));
    stream.getTracks().forEach((t) => t.stop());
    document
      .querySelector('[data-preview-panel]')!
      .dispatchEvent(new DragEvent('drop', { bubbles: true, dataTransfer: files }));
  });
  await page.getByText('Video · 160 × 90').waitFor();
  assert(await page.locator('video').evaluate((el: HTMLVideoElement) => el.paused && el.controls));
  await button('Close garden.webm').click();
  const message = page.getByLabel('Commit message', { exact: true });
  const commit = button('Commit 1 file locally');
  assert(await commit.isDisabled());
  await message.fill('  ');
  assert(await commit.isDisabled());
  await message.fill('Plant a tree');
  await commit.click();
  await button('Cancel').last().click();
  assert.equal(await page.locator('output').innerText(), '');
  await button('Change review').click();
  assert(await button('Commit locally').isDisabled());
  await page.getByRole('button', { name: /Review changed files/ }).click();
  await button('Select all').click();
  await button('Commit 2 files locally').click();
  const dialog = page.locator('[aria-modal=true]');
  await dialog.getByText(/earlier edits/).waitFor();
  await dialog.getByRole('button', { name: 'Commit 2 files locally' }).click();
  assert.deepEqual(JSON.parse(await page.locator('output').innerText()), {
    session: 'garden',
    review: 'two',
    files: ['sun.txt', 'shade.txt'],
    confirmUnverified: true,
    commit: 'Plant a tree'
  });
  await button('Attach terminal').click();
  await page.waitForFunction(() => document.body.dataset.reads === '0,4,');
  await button('Pause').click();
  await page.evaluate(() => (window as unknown as { rejectRead: () => void }).rejectRead());
  assert.equal(await page.locator('body').getAttribute('data-reads'), '0,4,');
  await button('Resume').click();
  await page.waitForFunction(() => document.body.dataset.exited === 'yes');
  assert.equal(await page.locator('body').getAttribute('data-reads'), '0,4,4,');
  assert(await button('Pause').evaluate((el) => document.activeElement === el));
  assert.deepEqual(errors, []);
  console.log(
    'Dock independence, multi-view selection, local previews, commit review and terminal resume passed.'
  );
} finally {
  await browser.close();
}
