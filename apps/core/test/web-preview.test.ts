import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  placePreview,
  previewBounds,
  previewMotion,
  whenPreviewVisible
} from '../src/lib/chats/web-preview.ts';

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

test('a hidden app waits for placement before requesting a short-lived ticket', async (t) => {
  let frame: FrameRequestCallback | undefined;
  const node = {
    dataset: { height: '0' },
    parentElement: null,
    closest: () => null,
    contains: (el: unknown) => el === node,
    getBoundingClientRect: () => ({
      left: 0,
      right: 600,
      top: 0,
      bottom: 500,
      width: 600,
      height: 500
    })
  } as unknown as HTMLElement;
  let covered = true;
  const doc = {
    hidden: true,
    querySelector: () => covered,
    querySelectorAll: () => [],
    elementFromPoint: () => node
  };
  const calls: unknown[] = [];
  const globals = {
    window: Object.assign(new EventTarget(), {
      __TAURI_INTERNALS__: {
        async invoke(_name: string, args: { ticket?: string }) {
          calls.push(args.ticket);
          return [calls.length === 1 ? 2 : 0, null];
        }
      }
    }),
    document: doc,
    innerWidth: 600,
    innerHeight: 500,
    requestAnimationFrame(fn: FrameRequestCallback) {
      frame = fn;
      return 1;
    },
    cancelAnimationFrame() {
      frame = undefined;
    }
  };
  Object.assign(globalThis, globals);
  t.after(() => {
    for (const key of Object.keys(globals)) Reflect.deleteProperty(globalThis, key);
  });
  const step = (time: number) => {
    const run = frame;
    frame = undefined;
    run?.(time);
  };
  let tickets = 0;
  whenPreviewVisible(node, true, () => tickets++);
  step(0);
  doc.hidden = false;
  step(19000);
  assert.equal(tickets, 0);
  covered = false;
  step(20000);
  step(21000);
  assert.equal(tickets, 1);
  const cancel = whenPreviewVisible(node, true, () => tickets++);
  cancel();
  step(22000);
  assert.equal(tickets, 1);

  // A suspended window can outlive the native view. Reauthorize instead of replaying its ticket.
  let reopened = 0;
  const states: string[] = [];
  const release = placePreview(
    { ticket: 'first', reopen: () => reopened++ },
    () => node,
    () => true,
    () => false,
    () => {},
    (state) => states.push(state)
  );
  step(23000);
  await Promise.resolve();
  step(30000);
  await Promise.resolve();
  assert.deepEqual(states, ['ready']);
  assert.deepEqual(calls, ['first', undefined]);
  assert.equal(reopened, 1);
  assert.ok(release);
  release();
});
