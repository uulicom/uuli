import { test } from 'node:test';
import assert from 'node:assert/strict';
import { previewBounds, previewMotion } from '../src/lib/chats/web-preview.ts';

test('the Mac resize handle does not obscure a whole tab, but a dialog or another view does', (t) => {
  const node = {
    parentElement: null,
    dataset: { width: '390', height: '844' },
    closest: () => null,
    contains: (el: unknown) => el === node,
    getBoundingClientRect: () => ({
      left: 300,
      right: 1400,
      top: 160,
      bottom: 900,
      width: 1100,
      height: 740
    })
  };
  let dialog = false,
    covered = false;
  const menu = { left: 1080.5, top: 80.25, right: 1256.5, bottom: 346.25, width: 176, height: 266 };
  let open = false;
  const doc = {
    querySelectorAll: () =>
      open ? [{ contains: () => false, getBoundingClientRect: () => menu }] : [],
    hidden: false,
    querySelector: () => dialog,
    elementFromPoint: (x: number, y: number) =>
      (x > 1385 && y > 885) || (covered && x === 850) ? null : node
  };
  Object.assign(globalThis, {
    document: doc,
    getComputedStyle: () => ({ visibility: 'visible' }),
    innerWidth: 1400,
    innerHeight: 900
  });
  t.after(() => {
    for (const k of ['getComputedStyle', 'document', 'innerWidth', 'innerHeight'])
      Reflect.deleteProperty(globalThis, k);
  });
  const bounds = () => previewBounds(node as unknown as HTMLElement)?.bounds ?? null;
  assert.deepEqual(bounds()?.slice(-2), [390, 844]);
  node.dataset = { width: '0', height: '0' };
  assert.deepEqual(bounds()?.slice(-2), [0, 0]);
  Reflect.deleteProperty(node.dataset, 'height');
  assert.deepEqual(bounds()?.slice(-2), [1280, -1]);
  open = true;
  const mac = () => previewBounds(node as unknown as HTMLElement, true);
  assert.equal(bounds(), null);
  assert.deepEqual(mac()?.cutout, [1080, 80, 177, 267]);
  menu.left = 1420;
  menu.right = 1596;
  assert.equal(mac()?.cutout, undefined);
  assert.deepEqual(bounds(), mac()?.bounds);
  open = false;
  covered = true;
  assert.equal(bounds(), null);
  covered = false;
  dialog = true;
  assert.equal(bounds(), null);
});

test('inline previews move with the transcript throughout a stream and the final scroll', () => {
  const parked = previewMotion();
  const rect = (y: number) => [1600, 200, y, 700, 438];
  assert.equal(parked(rect(300), false, 0, false), false);
  assert.equal(parked(rect(300), false, 20, true), false);
  for (const ms of [160, 300, 450, 610, 810, 1800]) {
    assert.equal(parked(rect(300 - ms / 10), false, ms, true), true);
  }
  assert.equal(parked(rect(120), false, 1820, false), true);
  assert.equal(parked(rect(120), false, 2300, true), false);
  assert.equal(parked(rect(120), false, 2500, false), false);
  assert.equal(parked(rect(100), false, 2520, false), true);
  assert.equal(parked(rect(0), true, 2540, true), false);
});
