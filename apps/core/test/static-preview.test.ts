import assert from 'node:assert/strict';
import { test } from 'node:test';
import { realpathSync, writeFileSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { useThrowawayHome } from './home.ts';
const root = realpathSync(useThrowawayHome('static-preview'));
const { staticPreview } = await import('../src/lib/server/live/static-preview.ts');

test('only web assets from the scoped result are reachable over loopback', async () => {
  const paths = ['index.html', 'styles.css', 'app.js', '.hidden.js', 'package.json'];
  writeFileSync(
    join(root, 'index.html'),
    '<link rel="stylesheet" href="styles.css"><button>Sum</button><script type="module" src="app.js"></script>'
  );
  writeFileSync(join(root, 'styles.css'), 'button{font-size:32px}');
  writeFileSync(
    join(root, 'app.js'),
    'document.querySelector("button").onclick=e=>e.target.textContent=2+3'
  );
  for (const file of ['.hidden.js', 'package.json', 'other.js'])
    writeFileSync(join(root, file), 'private');
  assert.equal(await staticPreview(root, paths, async () => false), undefined);
  const site = await staticPreview(root, paths, async () => true);
  assert.ok(site);
  try {
    const { url } = site;
    assert.equal((await fetch(url)).status, 200);
    for (const name of [
      '.hidden.js',
      'package.json',
      'other.js',
      '../app.js',
      '%2e%2e%2fapp.js',
      '/app.js'
    ]) {
      assert.equal((await fetch(new URL(name, url))).status, 404);
    }
    assert.equal((await fetch(url, { method: 'POST' })).status, 404);
    assert.equal((await fetch(url + 'app.js?v=1')).headers.get('content-type'), 'text/javascript');
    if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH) {
      const { chromium } = await import('playwright-core');
      const browser = await chromium.launch({
        executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
      });
      try {
        const page = await browser.newPage();
        await page.goto(url);
        const button = page.getByRole('button');
        assert.equal(await button.evaluate((el) => getComputedStyle(el).fontSize), '32px');
        await button.click();
        assert.equal(await button.textContent(), '5');
      } finally {
        await browser.close();
      }
    }
  } finally {
    site.close();
  }
  await assert.rejects(fetch(site.url));
  if (process.platform !== 'win32') {
    symlinkSync(join(root, 'other.js'), join(root, 'link.js'));
    assert.equal(await staticPreview(root, [...paths, 'link.js'], async () => true), undefined);
  }
});
