import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

test('the splash offers only the announced version and lets me leave during download', async () => {
  const elements: Record<
    string,
    { textContent: string; hidden: boolean; onclick?: () => Promise<void> }
  > = {};
  const document = {
    getElementById(id: string) {
      return (elements[id] = { textContent: '', hidden: true });
    }
  };
  let poll: () => Promise<void>;
  let phase = 'checking';
  const choices: string[] = [];
  const shell = {
    async invoke(name: string, { action, version }: { action: string; version: string | null }) {
      assert.equal(name, 'launch_update');
      if (action !== 'status') {
        assert.equal(version, '1.2.3');
        choices.push(action);
        phase = action === 'install' ? 'downloading' : 'open';
      }
      return { phase, version: phase === 'checking' ? '' : '1.2.3' };
    }
  };
  runInNewContext(readFileSync(new URL('../loading/launch.js', import.meta.url), 'utf8'), {
    document,
    window: { __TAURI_INTERNALS__: shell },
    setTimeout(fn: typeof poll) {
      poll = fn;
    },
    clearTimeout() {}
  });
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(elements.open.hidden, false);
  assert.equal(elements.install.hidden, true);
  phase = 'offer';
  await poll!();
  assert.match(elements.title.textContent, /1[.]2[.]3/);
  assert.equal(elements.install.hidden, false);
  assert.deepEqual(choices, []);
  await elements.install.onclick!();
  assert.equal(elements.install.hidden, true);
  assert.equal(elements.open.hidden, false);
  await elements.open.onclick!();
  assert.deepEqual(choices, ['install', 'open']);
  assert.equal(elements.open.hidden, true);
});
