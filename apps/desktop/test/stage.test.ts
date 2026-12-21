// Exercise the same stage script used by the native overlay, with an invented pointer.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

function stage(reduced = false) {
  const frames = new Map<number, (now: number) => void>();
  const lengths: number[] = [];
  let last = 0;
  let lines = 0;
  function frame(now: number) {
    for (const [id, callback] of [...frames]) {
      frames.delete(id);
      callback(now);
    }
  }
  const events: Record<string, (e: object) => void> = {};
  const answers: unknown[] = [];
  const tools = { contains: (e: unknown) => e === 'button', onclick: () => {} };
  const elements: Record<string, typeof tools> = {};
  const body = {
    className: '',
    classList: { contains: (name: string) => body.className.split(' ').includes(name) },
    setPointerCapture() {}
  };
  const brush = {
    scale() {},
    save() {},
    restore() {},
    rect() {},
    clip() {},
    setTransform() {},
    clearRect() {},
    setLineDash([length]: number[]) {
      lengths.push(length);
    },
    beginPath() {},
    arc() {},
    fill() {},
    moveTo() {},
    lineTo() {},
    stroke() {
      lines++;
    }
  };
  const document = {
    body,
    getElementById: (id: string) => {
      const element = { ...tools, style: {}, getContext: () => brush, replaceChildren() {} };
      elements[id] = element;
      return element;
    }
  };
  const window = {
    matchMedia: () => ({ matches: reduced }),
    requestAnimationFrame: (cb: (now: number) => void) => {
      frames.set(++last, cb);
      return last;
    },
    cancelAnimationFrame: (id: number) => frames.delete(id),
    addEventListener: (name: string, fn: (e: object) => void) => (events[name] = fn),
    __TAURI_INTERNALS__: {
      invoke: async (_command: string, answer: unknown) =>
        answers.push(JSON.parse(JSON.stringify(answer)))
    }
  };
  const api = runInNewContext(
    readFileSync(new URL('../loading/stage.js', import.meta.url), 'utf8') + '\nwindow.__uuliStage',
    { document, window, innerWidth: 800, innerHeight: 600 }
  );
  function mark(x: number, target = 'canvas') {
    const event = { pointerId: 1, button: 0, clientX: x, clientY: 24, target, preventDefault() {} };
    events.pointerdown(event);
    events.pointerup(event);
  }
  return { api, answers, elements, events, mark, frame, frames, lengths, lines: () => lines };
}

test('freehand regions wait for Done, accept dots, and keep controls out of the marks', () => {
  const { api, answers, elements, mark } = stage();
  api.pick();
  elements.apply.onclick();
  mark(12);
  mark(26);
  mark(35);
  mark(42, 'button');
  elements.undo.onclick();
  assert.deepEqual(answers, []);
  elements.apply.onclick();
  elements.apply.onclick();
  assert.deepEqual(answers, [{ strokes: [[[12, 24]], [[26, 24]]] }]);
});

test('Escape cancels the region and a new Agent hold has independent strokes', () => {
  const { api, answers, events, mark } = stage();
  api.pick();
  mark(42);
  events.keydown({ key: 'Escape' });
  api.rest();
  api.draw();
  mark(14);
  api.finish();
  assert.deepEqual(answers, [{}, { strokes: [[[14, 24]]] }]);
});

test('the assistant traces paths in drawing order and stops on dismissal or user drawing', () => {
  const draw = stage();
  const mark = {
    kind: 'path',
    points: [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 100 }
    ],
    bounds: [0, 0, 800, 600],
    weight: 4,
    color: 'mint'
  };
  const frame = { x: 0, y: 0 };
  draw.api.annotate(frame, [mark, mark]);
  draw.frame(0);
  draw.frame(100);
  draw.frame(210);
  assert.equal(draw.lengths.length, 2);
  assert.ok(draw.lengths[1] > draw.lengths[0] && draw.lengths[1] < 200);
  draw.frame(410);
  assert.equal(draw.lengths.length, 4);
  assert.ok(draw.lengths[3] < draw.lengths[2]);
  draw.api.rest();
  assert.equal(draw.frames.size, 0);
  draw.api.annotate(frame, [mark]);
  draw.api.draw();
  assert.equal(draw.frames.size, 0);
  const next = stage();
  next.api.annotate(frame, [mark, mark], 1);
  assert.equal(next.lines(), 2, 'the previous stroke is visible immediately');
  next.frame(0);
  next.frame(100);
  assert.equal(next.lengths.length, 1, 'only the new stroke animates');
  next.api.draw(true, true);
  assert.equal(next.frames.size, 0);
  const backdrop = next.lines();
  next.mark(44);
  next.api.finish();
  assert.deepEqual(next.answers, [{ strokes: [[[44, 24]]] }]);
  next.api.resume();
  assert.equal(next.lines(), backdrop, 'releasing the hold does not redraw the answer');
  next.events.resize({});
  assert.equal(next.lines(), backdrop + 4, 'the original scene is still available');
  next.api.pick(true, true);
  next.api.dropBackdrop();
  const dropped = next.lines();
  next.mark(56);
  next.api.finish();
  next.api.resume();
  assert.equal(next.lines(), dropped, 'no stale drawing after the display changes');
  const instant = stage(true);
  instant.api.annotate(frame, [mark, mark]);
  assert.equal(instant.frames.size, 0);
  assert.equal(instant.lines(), 4);
  assert.deepEqual(instant.lengths, []);
});
