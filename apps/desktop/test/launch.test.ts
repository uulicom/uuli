import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

test('the startup page never waits on a release or offers an install', () => {
  const html = readFileSync(new URL('../loading/index.html', import.meta.url), 'utf8');
  assert.doesNotMatch(html, /id="(?:open|install|transfer)"/);
});

test('the splash shows real steps, exports on demand during a stall and stays open on failure', async () => {
  const elements: Record<
    string,
    { textContent: string; hidden: boolean; onclick: () => Promise<void> }
  > = {};
  const document = {
    getElementById(id: string) {
      return (elements[id] = { textContent: '', hidden: true, onclick: async () => {} });
    }
  };
  const startup = { step: 'memory', issue: '', seconds: 0, stopped: false };
  let poll: (() => Promise<void>) | undefined;
  let outcome = 'cancelled';
  let exports = 0;
  let quit = false;
  const shell = {
    async invoke(name: string, args?: { action: string }) {
      if (name === 'startup_export') {
        assert.equal(args, undefined);
        exports++;
        return outcome;
      }
      assert.equal(name, 'launch_update');
      quit = args?.action === 'quit';
      return { phase: 'waiting', startup };
    }
  };
  runInNewContext(readFileSync(new URL('../loading/launch.js', import.meta.url), 'utf8'), {
    document,
    window: { __TAURI_INTERNALS__: shell },
    setTimeout(fn: typeof poll) {
      poll = fn;
    },
    clearTimeout() {
      poll = undefined;
    }
  });
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.match(elements.title.textContent, /memory/);
  assert.equal(elements.export.hidden, true);
  startup.seconds = 12;
  await poll!();
  assert.match(elements.elapsed.textContent, /12 seconds/);
  assert.equal(elements.export.hidden, false);
  assert.equal(exports, 0);
  await elements.export.onclick();
  assert.equal(elements.result.hidden, true);
  startup.step = 'search';
  startup.seconds = 0;
  await poll!();
  assert.match(elements.title.textContent, /search/);
  assert.equal(elements.export.hidden, true);
  startup.issue = 'retrying';
  await poll!();
  assert.match(elements.title.textContent, /problem/);
  assert.equal(elements.export.hidden, false);
  startup.stopped = true;
  startup.issue = 'timedOut';
  await poll!();
  assert.equal(poll, undefined);
  assert.match(elements.title.textContent, /problem/);
  assert.match(elements.detail.textContent, /search/);
  assert.equal(elements.quit.hidden, false);
  assert.equal(elements.open, undefined);
  assert.equal(elements.install, undefined);
  outcome = 'failed';
  await elements.export.onclick();
  assert.match(elements.result.textContent, /Couldn’t save/);
  outcome = 'saved';
  await elements.export.onclick();
  assert.match(elements.result.textContent, /Nothing was sent/);
  assert.equal(exports, 3);
  await elements.quit.onclick();
  assert.equal(quit, true);
  assert.doesNotMatch(
    readFileSync(new URL('../loading/index.html', import.meta.url), 'utf8'),
    /take a minute/
  );
});

test('only the bundled loading page can request a startup export', () => {
  const folder = new URL('../src-tauri/capabilities/', import.meta.url);
  const grants = readdirSync(folder)
    .filter((file) => file.endsWith('.json'))
    .map((file) => JSON.parse(readFileSync(new URL(file, folder), 'utf8')))
    .filter((capability) => capability.permissions.includes('allow-startup-export'));
  assert.equal(grants.length, 1);
  assert.deepEqual(grants[0].windows, ['loading']);
  assert.equal(grants[0].local, true);
  assert.equal(grants[0].remote, undefined);
});

test('desktop startup controls are limited to the Windows and Linux main window', () => {
  const folder = new URL('../src-tauri/capabilities/', import.meta.url);
  const grants = readdirSync(folder)
    .filter((file) => file.endsWith('.json'))
    .map((file) => JSON.parse(readFileSync(new URL(file, folder), 'utf8')))
    .filter((capability) => capability.permissions.includes('allow-desktop-startup'));
  assert.equal(grants.length, 1);
  assert.deepEqual(grants[0].windows, ['main']);
  assert.deepEqual(grants[0].platforms, ['linux', 'windows']);
  assert.equal(grants[0].local, false);
  assert.deepEqual(grants[0].remote.urls, ['http://127.0.0.1:*']);
});

test('HUD operations and settings stay on separate local desktop windows', () => {
  const folder = new URL('../src-tauri/capabilities/', import.meta.url);
  const grants = readdirSync(folder)
    .filter((file) => file.endsWith('.json'))
    .map((file) => JSON.parse(readFileSync(new URL(file, folder), 'utf8')));
  for (const [action, label] of [
    ['allow-hud-action', 'hud'],
    ['allow-hud-settings', 'main']
  ]) {
    const matches = grants.filter((c) => c.permissions.includes(action));
    assert.equal(matches.length, 1);
    assert.deepEqual(matches[0].windows, [label]);
    assert.deepEqual(matches[0].platforms, ['linux', 'windows']);
    assert.equal(matches[0].local, false);
    assert.deepEqual(matches[0].remote.urls, ['http://127.0.0.1:*']);
  }
});
