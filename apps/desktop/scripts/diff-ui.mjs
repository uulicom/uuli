import { chromium } from 'playwright-core';
import { build } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import tailwindcss from '@tailwindcss/vite';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';

// Run with node apps/desktop/scripts/diff-ui.mjs and a local Chrome installation.
// No real session, project checkout or connected AI is opened.
process.chdir(fileURLToPath(new URL('../../core/', import.meta.url)));
const output = mkdtempSync(resolve(tmpdir(), 'uuli-diff-ui-'));
const root = process.cwd();
const { output: bundle } = await build({
  configFile: false,
  resolve: { alias: { '#lib': resolve('src/lib') } },
  plugins: [
    svelte({ configFile: false }),
    tailwindcss(),
    {
      name: 'fixture',
      resolveId(id) {
        if (id === './DiffFixture.svelte') return resolve(root, 'src/lib/chats/DiffFixture.svelte');
        if (id === '/probe.js') return resolve(root, 'probe.js');
      },
      load(id) {
        if (id.endsWith('/DiffFixture.svelte'))
          return `
          <script>
            import PreviewStrip from './PreviewStrip.svelte';
            import Diff from './DiffWorkbench.svelte';
            import {appendExcerpt} from './diff-review.ts';
            import {PreviewTabs, setPreviewTabs} from './preview-tabs.svelte.ts';
            const previews = new PreviewTabs();
            setPreviewTabs(previews);
            previews.active = 'changes';
            let draft = $state('Existing draft');
            const request = {};
            let completed = $state('one');
            window.finishTurn = () => completed='three';
          </script>
          <main style="height:100vh" class="flex flex-col bg-surface-page text-content-primary">
            <header class="px-5 py-3 bg-surface-card font-display text-heading font-semibold">Build a watering schedule for my garden</header>
            <PreviewStrip changes count={5}/>
            <div class="relative min-h-0 flex-1">
              <Diff chat="garden" {request} {completed} active={previews.reviewing}
                oninsert={text => {draft = appendExcerpt(draft, text); previews.active = '';}} onchange={()=>{}}/>
              <textarea aria-label="Chat draft" inert={previews.reviewing} class:invisible={previews.reviewing} bind:value={draft}></textarea>
            </div>
          </main>`;
        if (id === resolve(root, 'probe.js'))
          return `import {mount} from 'svelte'; import './src/app.css'; import Fixture from './DiffFixture.svelte'; mount(Fixture,{target:document.body});`;
      }
    }
  ],
  build: {
    write: false,
    cssCodeSplit: false,
    rolldownOptions: { input: '/probe.js', output: { entryFileNames: 'probe.js' } }
  },
  logLevel: 'error'
});
let b;
try {
  b = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await b.newPage({ viewport: { width: 1190, height: 740 }, reducedMotion: 'reduce' });
  page.on('console', (m) => {
    if (m.type() === 'error') console.log(m.text().slice(0, 350));
  });
  page.on('pageerror', (e) => console.log(e.message));
  const files = [
    'src/garden.ts',
    'src/schedule.ts',
    'src/ui/PlantCard.svelte',
    'test/garden.test.ts',
    'README.md'
  ].map((path, i) => ({
    path,
    status: ['M', 'M', 'A', 'U', 'D'][i],
    added: [5, 3, 41, 72, 0][i],
    removed: [2, 4, 0, 0, 6][i],
    staged: i === 1,
    unstaged: i !== 1,
    binary: false,
    revision: 'rev'
  }));
  let a = 1,
    d = 1;
  const lines = [
    ' export function nextWatering(plant: Plant) {',
    '   const last = plant.wateredAt;',
    '-  const wait = 7;',
    '+  const wait = plant.interval ?? 5;',
    '+  if (plant.dormant) return null;',
    '   return addDays(last, wait);',
    ' }',
    ' ',
    ' export function inSeason(month: number) {',
    '-  return month > 2 && month < 9;',
    '+  return month >= 3 && month <= 10;',
    ' }',
    ' ',
    '+export const sunrise = "06:00";',
    '+export const sunset = "19:00";'
  ].map((t) => ({
    op: t[0],
    text: t.slice(1),
    old: t[0] === '+' ? null : a++,
    new: t[0] === '-' ? null : d++
  }));
  let color = 'blue';
  const calls = [];
  await page.route('**/api/chats/**', (route) => {
    const r = route.request(),
      url = new URL(r.url()),
      path = url.searchParams.get('path');
    let data;
    if (r.method() === 'POST') {
      calls.push(r.postDataJSON());
      data = { ok: true };
    } else if (url.pathname.endsWith('/revert'))
      data = {
        revision: 'rev',
        files: files.slice(0, 2).map((f, i) => ({ ...f, manual: i === 0 }))
      };
    else if (path)
      data = {
        lines:
          path === files[1].path
            ? Array.from({ length: 8000 }, (_, i) => ({
                op: '+',
                text: 'const number = ' + i,
                old: null,
                new: i + 1
              }))
            : [...lines.slice(0, -1), { ...lines.at(-1), text: color }],
        binary: false,
        truncated: false
      };
    else
      data = {
        git: true,
        base: 'main',
        added: 121,
        removed: 12,
        files: files.map((f, i) => (i ? f : { ...f, revision: color })),
        total: files.length,
        turns: [
          { turnId: 'one', added: 121, removed: 12, filesChanged: 5, createdAt: '2026-12-27' }
        ]
      };
    return route.fulfill({ json: data });
  });
  page.setDefaultTimeout(7000);
  const origin = 'http://127.0.0.1/';
  await page.route(origin, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><html><body><script type="module" src="/probe.js"></script></body></html>'
    })
  );
  await page.route('**/*.js', (route) => {
    const chunk = bundle.find((c) => origin + c.fileName === route.request().url());
    assert.equal(chunk?.type, 'chunk');
    return route.fulfill({ contentType: 'application/javascript', body: chunk.code });
  });
  await page.goto(origin);
  await page.addStyleTag({
    content: String(bundle.find((c) => c.fileName.endsWith('.css')).source)
  });
  const click = async (name) => page.getByRole('button', { name, exact: true }).click();
  await page.locator('.line').first().waitFor();
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: output + '/wave1-light.png' });
  const current = (color) =>
    page.getByText(color, { exact: true }).first().waitFor({ timeout: 3000 });
  await current('blue');
  await click('Chat');
  color = 'green';
  await click('Changes 5');
  await current('green');
  await page.screenshot({ path: output + '/second-turn.png' });
  color = 'purple';
  await page.evaluate(() => window.finishTurn());
  await current('purple');
  await page.keyboard.press('n');
  await page.getByText('2 of 3 changes').waitFor();
  await page.keyboard.press('p');
  await page.getByText('1 of 3 changes').waitFor();
  await page.getByText('Split', { exact: true }).click();
  await page.evaluate(() => document.documentElement.classList.add('dark'));
  await page.locator('.line.split').first().waitFor();
  const line = (n) =>
    page.getByRole('button', { name: 'Comment on updated line ' + n, exact: true });
  async function point(n, offset = 8) {
    const box = await line(n).boundingBox();
    await page.mouse.move(box.x + offset, box.y + 10, { steps: 5 });
  }
  async function selected(expected) {
    const pressed = await page.locator('.number[aria-pressed=true]').allTextContents();
    assert.deepEqual(pressed.map(Number), expected);
    const highlighted = await page
      .locator('.cell.chosen')
      .evaluateAll((cells) => cells.map((c) => Number(c.dataset.new)));
    assert.deepEqual(highlighted, expected);
  }
  await point(3);
  await page.mouse.down();
  await point(7);
  await selected([3, 4, 5, 6, 7]);
  await point(4, 70);
  await selected([3, 4]);
  await page.mouse.up();
  await page
    .getByRole('textbox', { name: 'Review comment' })
    .fill('Can we keep the weekly default for indoor plants?');
  await page.screenshot({ path: output + '/wave1-dark.png' });
  await click('Chat');
  color = 'orange';
  await page.keyboard.press('Control+Shift+D');
  await page.getByText('Changes will refresh when you finish your comment.').waitFor();
  assert.match(
    await page.getByRole('textbox', { name: 'Review comment' }).inputValue(),
    /indoor plants/
  );
  await click('Add to chat');
  assert.match(
    await page.getByRole('textbox', { name: 'Chat draft' }).inputValue(),
    /Existing draft\n\nCan we keep[^]*indoor plants[^]*lines 3 to 4[^]*```$/
  );
  await click('Changes 5');
  await current('orange');
  assert.equal(await page.getByRole('textbox', { name: 'Review comment' }).count(), 0);
  await page.getByText('Unified', { exact: true }).click();
  await page.evaluate(() => document.documentElement.classList.remove('dark'));
  const draft = page.getByRole('textbox', { name: 'Chat draft' });
  const field = page.getByRole('textbox', { name: 'Review comment' });
  for (const shortcut of ['Meta+Enter', 'Control+Enter']) {
    await point(6);
    await page.mouse.down();
    await point(2);
    await selected([2, 3, 4, 5, 6]);
    await point(5);
    await selected([5, 6]);
    await page.mouse.up();
    await field.press(shortcut);
    assert.ok(await field.isVisible());
    await field.fill('Check this calculation.');
    await field.press('Enter');
    await field.pressSequentially('Should we adjust the interval?');
    assert.match(await field.inputValue(), /calculation\.\nShould/);
    await page.screenshot({ path: output + '/review-light.png' });
    await field.press(shortcut);
    await draft.waitFor();
    assert.match(await draft.inputValue(), /Should we adjust the interval[^]*lines 5 to 6[^]*```$/);
    await click('Changes 5');
    await current('orange');
  }
  await page.getByText('schedule.ts', { exact: true }).click();
  await page.getByText('const number = 0').first().waitFor();
  const region = page.getByRole('region', { name: 'Changed lines' });
  await region.evaluate((el) => (el.scrollTop = el.scrollHeight));
  await page.getByText('const number = 7999', { exact: true }).waitFor();
  assert.ok((await region.innerText()).includes('7999'));
  assert.ok((await page.locator('.line').count()) < 70);
  const scroll = await region.evaluate((el) => el.scrollTop);
  await click('Chat');
  await page.keyboard.press('n');
  await click('Changes 5');
  await page.waitForFunction(() => !document.querySelector('[aria-label="Refresh"]')?.disabled);
  assert.equal(await region.evaluate((el) => el.scrollTop), scroll);
  await click('Unstage');
  assert.equal(calls[0].action, 'unstage');
  await page.getByRole('combobox', { name: 'Compare changes' }).click();
  await page.getByRole('option', { name: /Turn 1/ }).click();
  await click('Revert to before this turn');
  const revert = page.getByRole('button', { name: 'Revert turn', exact: true });
  await revert.waitFor();
  assert.ok(await revert.isDisabled());
  await page.keyboard.press('Control+Shift+D');
  assert.ok(await revert.isVisible());
  await page.screenshot({ path: output + '/wave1-revert.png' });
  await page.getByRole('checkbox').check();
  await revert.click();
  assert.equal(calls[1].overwrite, true);
  await page.getByText('Turn reverted.').waitFor();
  await page.keyboard.press('Control+Shift+D');
  await page.getByRole('textbox', { name: 'Chat draft' }).waitFor();
  files.length = 0;
  await click('Changes 5');
  await page.getByText('No changes in this view.').waitFor();
  assert.equal(await page.locator('.line').count(), 0);
  console.log('Diff review passed. Screenshots saved to', output);
} finally {
  await b?.close();
}
