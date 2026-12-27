import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { checkIterator } from '../scripts/check-glib.ts';

test('the Linux guard checks the desktop and every dependency while affected GLib is present', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'glib-check-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  function crate(name: string, version: string, source: string) {
    const dir = join(root, name, version);
    mkdirSync(join(dir, 'src'), { recursive: true });
    writeFileSync(join(dir, 'src/lib.rs'), source);
    return { name, version, manifest_path: join(dir, 'Cargo.toml') };
  }

  const old = crate('glib', '0.18.5', 'pub use variant_iter::VariantStrIter;');
  const fixed = crate('glib', '0.20.0', 'pub use variant_iter::VariantStrIter;');
  const app = crate('uuli', '0.0.1', 'let array_iter_strings = 1;');
  const dependency = crate('example', '1.0.0', 'use glib::VariantStrIter as Iter;');
  checkIterator([app, old]);
  checkIterator([app, fixed, dependency]);
  assert.throws(
    () => checkIterator([app, old, fixed, dependency]),
    /example@1.0.0 src\/lib.rs:1 references VariantStrIter/
  );
  writeFileSync(join(root, 'uuli', '0.0.1', 'src', 'window.rs'), '\nvalue.array_iter_str()?;');
  assert.throws(
    () => checkIterator([app, old]),
    /uuli@0.0.1 src\/window.rs:2 references array_iter_str/
  );
  assert.throws(() => checkIterator([app]), /Missing GLib/);
  assert.throws(() => checkIterator([old]), /Missing desktop/);
});
