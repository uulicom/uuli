// Exercise the same stage script used by the native overlay, with an invented pointer.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

function stage() {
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
    beginPath() {},
    arc() {},
    fill() {},
    moveTo() {},
    lineTo() {},
    stroke() {}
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
  return { api, answers, elements, events, mark };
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
