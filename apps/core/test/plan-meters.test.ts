import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { clock, dateWords } from '@uuli/contract';
import { compile, compileModule } from 'svelte/compiler';
import { render } from 'svelte/server';

const hooks = registerHooks({
  load(url, context, next) {
    // The popover library ships uncompiled components and rune modules.
    const build = url.endsWith('.svelte')
      ? compile
      : url.endsWith('.svelte.js')
        ? compileModule
        : undefined;
    if (!build) return next(url, context);
    const filename = fileURLToPath(url);
    return {
      shortCircuit: true,
      format: 'module',
      source: build(readFileSync(filename, 'utf8'), { filename, generate: 'server' }).js.code
    };
  }
});
const { default: PlanMeters } = await import('../src/lib/chats/PlanMeters.svelte');
hooks.deregister();

const words = (at: number) =>
  'Updated ' + dateWords(new Date(at)) + ' at ' + clock(new Date(at)) + '"';

test('each meter says when its own window was reported', () => {
  const now = Date.now();
  const earlier = now - 10 * 60_000;
  const expires = now + 5 * 60_000;
  // A later 5-hour report moves the shared time. The weekly reading is still the earlier one.
  const usage = {
    week: { left: 80, asOf: earlier, expires },
    fiveHours: { left: 40, asOf: now, expires },
    asOf: now
  };
  const html = render(PlanMeters, { props: { usage } as never }).body;
  const titles = html.match(/title="Updated [^"]*"/g) ?? [];
  assert.equal(titles.length, 2);
  assert.ok(titles[0].endsWith(words(earlier)));
  assert.ok(titles[1].endsWith(words(now)));
  assert.notEqual(words(earlier), words(now));
});

test('an expired window claims no update time', () => {
  const now = Date.now();
  const week = { left: 80, asOf: now - 20 * 60_000, expires: now - 1 };
  const html = render(PlanMeters, { props: { usage: { week, asOf: now } } as never }).body;
  assert.doesNotMatch(html, /Updated /);
  assert.match(html, /No current usage reported by this AI/);
});
