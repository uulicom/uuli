import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { holdComposer, watchComposer } from '../src/lib/voice/composer-dictation.ts';

// Use real channels and synthetic webview controls. No microphone or Mac keys.
function chat(t: TestContext) {
  const selection = { rangeCount: 0 };
  const box = Object.assign(new EventTarget(), {
    scrollTop: 0,
    scrollHeight: 500,
    value: 'One two three',
    selectionStart: 4,
    selectionEnd: 7,
    isConnected: true,
    readOnly: false,
    closest: () => null,
    setSelectionRange(start: number, end: number) {
      selection.rangeCount = 1;
      this.selectionStart = start;
      this.selectionEnd = end;
    }
  });
  const view = Object.assign(new EventTarget(), {
    __TAURI_INTERNALS__: {},
    getSelection: () => selection
  });
  const page = Object.assign(new EventTarget(), {
    hasFocus: (): boolean => true,
    activeElement: box,
    querySelector: () => null,
    execCommand(command: string, _ui: boolean, words: string) {
      assert.equal(command, 'insertText');
      box.value =
        box.value.slice(0, box.selectionStart) + words + box.value.slice(box.selectionEnd);
      const caret = box.selectionStart + words.length;
      box.setSelectionRange(caret, caret);
      box.dispatchEvent(new Event('input'));
      return true;
    }
  });
  Object.assign(globalThis, { window: view, document: page });
  const stop = watchComposer(box as unknown as HTMLTextAreaElement);
  t.after(() => {
    stop();
    Reflect.deleteProperty(globalThis, 'window');
    Reflect.deleteProperty(globalThis, 'document');
  });
  return { box, view, page, stop, selection };
}

test('a focused composer repairs a missing caret and replaces the selected range exactly once', async (t) => {
  const { box, selection } = chat(t);
  const hold = await holdComposer();
  assert.ok(hold);
  assert.equal(selection.rangeCount, 1);
  assert.equal(await hold.deliver('🐘'), 'inserted');
  assert.equal(box.value, 'One 🐘 three');
  assert.equal(box.selectionStart, 6);
  assert.equal(box.scrollTop, 0);
  assert.equal(await hold.deliver('again'), 'moved');
  assert.equal(box.value, 'One 🐘 three');
});

test('dictation at the end follows the caret after the composer grows', async (t) => {
  const { box } = chat(t);
  box.setSelectionRange(box.value.length, box.value.length);
  box.addEventListener('input', () => queueMicrotask(() => (box.scrollHeight = 800)));
  const hold = await holdComposer();
  assert.ok(hold);
  assert.equal(await hold.deliver(' more words'.repeat(100)), 'inserted');
  assert.equal(box.scrollTop, 800);
});

test('an empty WebKit selection restores the last caret only for an unchanged draft', (t) => {
  const { box, page, selection } = chat(t);
  box.setSelectionRange(4, 4);
  page.dispatchEvent(new Event('selectionchange'));
  selection.rangeCount = 0;
  box.selectionStart = box.selectionEnd = 0;
  page.dispatchEvent(new Event('selectionchange'));
  assert.equal(box.selectionStart, 4);
  assert.equal(box.selectionEnd, 4);
  box.value = 'new';
  selection.rangeCount = 0;
  box.selectionStart = box.selectionEnd = 1;
  page.dispatchEvent(new Event('selectionchange'));
  assert.equal(box.selectionStart, 1);
});

test('a chat never claims dictation for another control or a background window', async (t) => {
  const { page, box } = chat(t);
  page.hasFocus = () => false;
  assert.equal(await holdComposer(), null);
  page.hasFocus = () => true;
  box.readOnly = true;
  assert.equal(await holdComposer(), null);
});

test('an edit, selection change, lost focus or cancellation invalidates the original hold', async (t) => {
  const { box, view } = chat(t);
  for (const change of [
    () => box.dispatchEvent(new Event('input')),
    () => box.selectionEnd++,
    () => box.dispatchEvent(new Event('blur')),
    () => view.dispatchEvent(new Event('blur'))
  ]) {
    const hold = await holdComposer();
    assert.ok(hold);
    change();
    assert.equal(await hold.deliver('wrong place'), 'moved');
  }
  const cancelled = await holdComposer();
  assert.ok(cancelled);
  cancelled.cancel();
  assert.equal(await cancelled.deliver('cancelled'), 'moved');
  assert.equal(box.value, 'One two three');
});

test('reusing the same textarea in another chat cannot accept the previous hold', async (t) => {
  const { box, stop } = chat(t);
  const hold = await holdComposer();
  assert.ok(hold);
  stop();
  const next = watchComposer(box as unknown as HTMLTextAreaElement);
  t.after(next);
  assert.notEqual(await hold.deliver('wrong chat'), 'inserted');
  assert.equal(box.value, 'One two three');
});
