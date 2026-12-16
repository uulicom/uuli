import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { findSettings } from '../src/lib/settings/catalog.ts';

test('the first paint follows the system unless this profile chose a theme', () => {
  const html = readFileSync(new URL('../src/app.html', import.meta.url), 'utf8');
  const script = html.match(/<script\s*>([\s\S]+?)<\/script\s*>/i)?.[1];
  assert.ok(script);
  for (const systemDark of [false, true]) {
    for (const saved of [null, 'system', 'light', 'dark', 'unknown', 'blocked']) {
      const classes = new Set<string>();
      const dataset: Record<string, string> = {};
      runInNewContext(script, {
        localStorage: {
          getItem(key: string) {
            assert.equal(key, 'uuli.appearance');
            if (saved === 'blocked') throw Error('storage unavailable');
            return saved;
          }
        },
        matchMedia: (query: string) => ({
          matches: query === '(prefers-color-scheme: dark)' && systemDark
        }),
        document: {
          documentElement: {
            dataset,
            classList: {
              toggle(name: string, on: boolean) {
                if (on) classes.add(name);
                else classes.delete(name);
              }
            }
          }
        }
      });
      const mode = saved === 'dark' || saved === 'light' ? saved : 'system';
      assert.equal(dataset.appearance, mode);
      assert.equal(classes.has('dark'), mode === 'system' ? systemDark : mode === 'dark');
    }
  }
});

test('light mode, dark mode and theme lead to the appearance control', () => {
  for (const term of ['light mode', 'dark mode', 'theme', 'appearance', 'system appearance']) {
    assert.equal(findSettings(term, false)[0]?.id, 'appearance', term);
  }
});
