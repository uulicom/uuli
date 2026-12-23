import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { printLinuxDraft } from '../src/lib/make/print.ts';

function draft(t: TestContext) {
  const steps: string[] = [];
  const attrs = new Map<string, string>();
  const heading = 'Apricots <b>for the gate</b>';
  const page = {
    title: '',
    body: { appendChild: (child: string) => steps.push(child) },
    importNode: (node: unknown, deep: boolean) => {
      assert.equal(node, saved);
      assert.equal(deep, true);
      return 'draft only';
    }
  };
  const frame = {
    style: {},
    srcdoc: '',
    onload: () => {},
    setAttribute: (name: string, value: string) => attrs.set(name, value),
    contentWindow: {
      print: () => {
        steps.push('print');
      }
    },
    contentDocument: page,
    remove: () => steps.push('removed')
  };
  const saved = {
    isConnected: true,
    querySelector: () => ({ textContent: heading }),
    ownerDocument: {
      createElement: () => frame,
      body: { appendChild: () => queueMicrotask(() => frame.onload()) }
    }
  } as unknown as HTMLElement;
  Object.assign(globalThis, {
    requestAnimationFrame: (draw: () => void) => {
      steps.push('layout');
      draw();
    }
  });
  t.after(() => {
    Reflect.deleteProperty(globalThis, 'requestAnimationFrame');
  });
  return { saved, attrs, frame, page, heading, steps };
}

test('printing copies only the saved page, keeps titles as text and removes the frame on return', async (t) => {
  const { saved, attrs, frame, page, heading, steps } = draft(t);
  await printLinuxDraft(saved);
  assert.deepEqual(steps, ['draft only', 'layout', 'print', 'removed']);
  assert.equal(attrs.get('sandbox'), 'allow-same-origin allow-modals');
  assert.match(frame.srcdoc, /default-src 'none'/);
  assert.ok(!frame.srcdoc.includes(heading));
  assert.equal(page.title, heading);
});

test('leaving a saved draft while the print page loads cancels the dialog', async (t) => {
  const { saved, steps } = draft(t);
  const pending = printLinuxDraft(saved);
  Object.assign(saved, { isConnected: false });
  await pending;
  assert.deepEqual(steps, ['removed']);
});

test('a print failure reaches the caller without leaving a copy behind', async (t) => {
  const { saved, frame, steps } = draft(t);
  frame.contentWindow.print = () => {
    throw new Error('No dialog');
  };
  await assert.rejects(printLinuxDraft(saved), /No dialog/);
  assert.deepEqual(steps, ['draft only', 'layout', 'removed']);
});
