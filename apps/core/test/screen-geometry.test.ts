// A place in a picture of the screen, turned back into a place on the screen: the math a click
// would rest on.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { moveMark, walkthrough, type Annotation } from '../src/lib/screen/annotations.ts';
import {
  boxToScreen,
  centreOnScreen,
  scaleOf,
  toPicture,
  toScreen,
  type Shot
} from '../src/lib/screen/geometry.ts';

// A 640 by 400 point region at (100, 80) on a Retina screen, sent at half its pixels.
const shot: Shot = {
  kind: 'region',
  origin: { x: 100, y: 80 },
  size: { width: 640, height: 400 },
  pixels: { width: 1280, height: 800 },
  sent: { width: 640, height: 400 }
};

test('a Retina picture has two pixels a point as taken, and one as sent', () => {
  assert.deepEqual(scaleOf(shot), { x: 2, y: 2 });
  assert.deepEqual(scaleOf(shot, 'sent'), { x: 1, y: 1 });
});

test("the picture's corners are the region's corners on the screen", () => {
  assert.deepEqual(toScreen(shot, { x: 0, y: 0 }), { x: 100, y: 80 });
  assert.deepEqual(toScreen(shot, { x: 1280, y: 800 }), { x: 740, y: 480 });
  assert.deepEqual(toScreen(shot, { x: 640, y: 400 }, 'sent'), { x: 740, y: 480 });
});

test('a box of words in the picture is where a click on it would land', () => {
  const box = { x: 200, y: 100, width: 120, height: 40 };
  assert.deepEqual(boxToScreen(shot, box), { x: 200, y: 130, width: 60, height: 20 });
  assert.deepEqual(centreOnScreen(shot, box), { x: 230, y: 140 });
});

test('a region on a second screen to the left keeps its negative place', () => {
  const left: Shot = { ...shot, origin: { x: -1800, y: -40 }, sent: undefined };
  assert.deepEqual(toScreen(left, { x: 20, y: 20 }), { x: -1790, y: -30 });
  // Not made ready yet: as sent is as taken.
  assert.deepEqual(scaleOf(left, 'sent'), { x: 2, y: 2 });
});

test('a place on the screen maps back into the picture, or to nothing outside it', () => {
  assert.deepEqual(toPicture(shot, { x: 230, y: 140 }), { x: 260, y: 120 });
  assert.equal(toPicture(shot, { x: 99, y: 140 }), null);
  assert.equal(toPicture(shot, { x: 230, y: 481 }), null);
});

// The pill's own rule for staying open, beside the geometry since neither needs a home.
const { idleCentre, staysOpen } = await import('../src/routes/pill/shell.ts');

test('the sphere grows from the folded centre on each edge', () => {
  const screen = { availWidth: 1440, availHeight: 900 };
  assert.deepEqual(idleCentre('top', 2, 234, 122, screen), { x: 117, y: 25 });
  assert.deepEqual(idleCentre('bottom', 2, 234, 122, screen), { x: 117, y: 97 });
  assert.deepEqual(idleCentre('left', 2, 234, 122, screen), { x: 25, y: 25 });
  assert.deepEqual(idleCentre('right', 2, 234, 122, screen), { x: 209, y: 25 });
});

test('the sphere stays at its original spot when the expanded panel is pushed away from a corner', () => {
  const screen = { availWidth: 1440, availHeight: 540 };
  assert.deepEqual(idleCentre('top', 0, 436, 122, screen), { x: 138, y: 25 });
  assert.deepEqual(idleCentre('bottom', 4, 436, 122, screen), { x: 298, y: 97 });
  assert.deepEqual(idleCentre('right', 4, 436, 122, screen), { x: 411, y: 38 });
});

test('a webview still reporting its folded bounds cannot push the starting mark out of view', () => {
  const folded = { availWidth: 50, availHeight: 50 };
  assert.deepEqual(idleCentre('bottom', 2, 450, 122, folded), { x: 225, y: 97 });
  assert.deepEqual(idleCentre('left', 2, 306, 122, folded), { x: 25, y: 25 });
});

const idle = {
  typing: false,
  text: '',
  busy: false,
  listening: false,
  result: false,
  note: false,
  looks: 0,
  asking: false,
  settled: false
};

test('an answer holds the pill open until it is put in, copied or left behind', () => {
  assert.equal(staysOpen(idle), false);
  assert.equal(staysOpen({ ...idle, result: true }), true);
  assert.equal(staysOpen({ ...idle, note: true }), true);
  assert.equal(staysOpen({ ...idle, result: true, note: true, settled: true }), false);
  // Their own unsent words and a question waiting on them still hold it.
  assert.equal(staysOpen({ ...idle, text: 'reply yes', settled: true }), true);
  assert.equal(staysOpen({ ...idle, asking: true, settled: true }), true);
});

test('walkthrough screens narration per step and as a whole', () => {
  const line = (speech: string) => ({ speech, marks: [] });
  const split = walkthrough([line('private'), line('data')], [], (s) => s.includes('private data'));
  assert.equal(split.speech, '');
  assert.ok(split.steps.every((s) => !s.speech));
  const bounded = walkthrough(
    [null, line('secret'), line('x'.repeat(1001)), line('OK')],
    [],
    (s) => s === 'secret'
  );
  assert.deepEqual(bounded.steps, [{ speech: 'OK', through: 0 }]);
});

test('a translated vector keeps its relative path and captured dimensions', () => {
  const mark: Annotation = {
    kind: 'vector',
    bounds: [-120, 32, 600, 500],
    color: 'mint',
    weight: 3,
    label: '',
    fill: '',
    points: [{ x: -120, y: 32 }],
    d: 'M10 20 L70 40'
  };
  const moved = moveMark(mark, 270, -60);
  assert.deepEqual(moved, { ...mark, bounds: [270, -60, 600, 500], points: [{ x: 270, y: -60 }] });
  assert.deepEqual(moveMark(moved, -120, 32), mark);
  assert.equal(moveMark(mark, -120, 32), mark);
});
