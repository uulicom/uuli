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
        if (id === '/probe.js') return resolve(root, 'probe.js');
      },
      load(id) {
        if (id === resolve(root, 'probe.js'))
          return `import {mount} from 'svelte'; import './src/app.css'; import Diff from './src/lib/chats/DiffWorkbench.svelte'; mount(Diff,{target:document.body,props:{chat:'garden',request:{},onclose(){window.closedDiff=true},oninsert(text){window.inserted=text},onchange(){}}});`;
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
            : lines,
        binary: false,
        truncated: false
      };
    else
      data = {
        git: true,
        base: 'main',
        added: 121,
        removed: 12,
        files,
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
  await page.keyboard.press('n');
  await page.getByText('2 of 3 changes').waitFor();
  await page.keyboard.press('p');
  await page.getByText('1 of 3 changes').waitFor();
  await page.getByText('Split', { exact: true }).click();
  await page.evaluate(() => document.documentElement.classList.add('dark'));
  await page.locator('.line.split').first().waitFor();
  const line = (n) =>
    page.getByRole('button', { name: 'Comment on updated line ' + n, exact: true });
  const start = await line(3).boundingBox(),
    end = await line(4).boundingBox();
  await page.mouse.move(start.x + 8, start.y + 10);
  await page.mouse.down();
  await page.mouse.move(end.x + 8, end.y + 10, { steps: 5 });
  await page.mouse.up();
  await page
    .getByRole('textbox', { name: 'Review comment' })
    .fill('Can we keep the weekly default for indoor plants?');
  await page.screenshot({ path: output + '/wave1-dark.png' });
  await click('Add to chat');
  assert.match(await page.evaluate(() => window.inserted), /lines 3 to 4/);
  await click('Cancel');
  await page.getByText('schedule.ts', { exact: true }).click();
  await page.getByText('const number = 0').first().waitFor();
  const region = page.getByRole('region', { name: 'Changed lines' });
  await region.evaluate((el) => (el.scrollTop = el.scrollHeight));
  await page.getByText('const number = 7999', { exact: true }).waitFor();
  assert.ok((await region.innerText()).includes('7999'));
  assert.ok((await page.locator('.line').count()) < 70);
  await click('Unstage');
  assert.equal(calls[0].action, 'unstage');
  await page.getByRole('combobox', { name: 'Compare changes' }).click();
  await page.getByRole('option', { name: /Turn 1/ }).click();
  await click('Revert to before this turn');
  const revert = page.getByRole('button', { name: 'Revert turn', exact: true });
  await revert.waitFor();
  assert.ok(await revert.isDisabled());
  await page.screenshot({ path: output + '/wave1-revert.png' });
  await page.getByRole('checkbox').check();
  await revert.click();
  assert.equal(calls[1].overwrite, true);
  await page.getByText('Turn reverted.').waitFor();
  await page.keyboard.press('Control+Shift+D');
  assert.ok(await page.evaluate(() => window.closedDiff));
  console.log('Diff review passed. Screenshots saved to', output);
} finally {
  await b?.close();
}
