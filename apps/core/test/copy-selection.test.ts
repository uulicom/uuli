import assert from 'node:assert/strict';
import { test } from 'node:test';
import { choicesFor } from '#lib/chats/passages.ts';
import { copySelection, writeClipboard } from '#lib/ui/copy-selection.ts';

// Just the parts of a DOM range and copy event used by the handler. No system clipboard.
const text = (textContent: string) => ({ nodeType: 3, textContent });
function el(
  localName: string,
  children: { textContent: string }[],
  attrs: Record<string, string> = {}
) {
  return {
    nodeType: 1,
    localName,
    childNodes: children,
    textContent: children.map((c) => c.textContent).join(''),
    getAttribute: (key: string) => attrs[key] ?? null
  };
}

function copy(
  plain: string,
  fragment = el('div', [text(plain)]),
  parent: object = el('div', []),
  overrides: object = {}
) {
  const data: Record<string, string> = {};
  let handled = false;
  const selection = {
    isCollapsed: !plain,
    toString: () => plain,
    rangeCount: 1,
    getRangeAt: () => ({
      cloneContents: () => ({ ...fragment, nodeType: 11 }),
      commonAncestorContainer: parent
    })
  };
  const event = {
    clipboardData: {
      setData: (key: string, value: string) => {
        data[key] = value;
      }
    },
    currentTarget: { getSelection: () => selection },
    preventDefault: () => {
      handled = true;
    },
    ...overrides
  };
  copySelection(event as unknown as Parameters<typeof copySelection>[0]);
  return handled ? data : null;
}

// Only the wrapper has a style. The source's colours and attributes never travel.
const wrap = (tag: 'div' | 'span', content: string) =>
  `<${tag} style="color: inherit; caret-color: auto; background-color: transparent">${content}</${tag}>`;

test('the destination chooses the colours, with bold, links, code and lists intact', () => {
  const a = el('a', [text('A & B')], {
    href: 'https://example.org/?a=1&b=2',
    style: 'color:white',
    onclick: 'run()'
  });
  const fragment = el('div', [
    el('p', [el('strong', [a]), text(' today')], { bgcolor: 'black' }),
    el('ol', [el('li', [el('em', [text('Next')])])], { start: '3' }),
    el('pre', [el('code', [el('span', [text('x < y\n  ok')], { class: 'hljs' })])])
  ]);
  const plain = 'A & B today\n\nNext\nx < y\n  ok';
  assert.deepEqual(copy(plain, fragment), {
    'text/plain': plain,
    'text/html': wrap(
      'div',
      '<p><strong><a href="https://example.org/?a=1&amp;b=2">A &amp; B</a></strong> today</p><ol start="3"><li><em>Next</em></li></ol><pre><code>x &lt; y\n  ok</code></pre>'
    )
  });
});

test('a selection inside styled text keeps only the selected words and safe enclosing marks', () => {
  const parent = {
    ...text('Full heading'),
    parentElement: {
      ...el('strong', []),
      parentElement: el('a', [], { href: 'https://example.org/' })
    }
  };
  assert.deepEqual(copy('heading', undefined, parent), {
    'text/plain': 'heading',
    'text/html': wrap('span', '<a href="https://example.org/"><strong>heading</strong></a>')
  });
  assert.deepEqual(copy('page', undefined, el('a', [], { href: 'javascript:void(0)' })), {
    'text/plain': 'page'
  });
});

test('hidden content and CSS-only multiline layouts fall back to the exact plain selection', () => {
  const plain = 'One\n  two';
  assert.deepEqual(
    copy(plain, el('div', [text('One'), el('strong', [text('hidden')]), text('  two')])),
    { 'text/plain': plain }
  );
  assert.deepEqual(copy(plain, el('div', [el('b', [text(plain)])])), { 'text/plain': plain });
  const wrapped = el('div', [el('p', [text(plain)]), el('strong', [text('three')])]);
  assert.deepEqual(copy(plain + '\nthree', wrapped), { 'text/plain': plain + '\nthree' });
});

test('adjacent blocks keep their breaks and empty links leave their addresses behind', () => {
  const icon = el('a', [el('svg', [])], { href: 'https://example.org/unused' });
  const blocks = el('div', [el('div', [text('One')]), icon, el('div', [text('Two')])]);
  assert.deepEqual(copy('One\nTwo', blocks), {
    'text/plain': 'One\nTwo',
    'text/html': wrap('div', '<div>One</div><div>Two</div>')
  });
  const breaks = el('div', [el('p', [text('One'), el('br', []), text('\nTwo')])]);
  assert.equal(copy('One\nTwo', breaks)?.['text/html'], wrap('div', '<p>One<br>\nTwo</p>'));
});

test('link labels are checked as text even when they look like markup', () => {
  const href = 'https://example.org/';
  const label = '<script>';
  const fragment = el('div', [
    el('a', [el('span', [text(' ')])], { href: 'https://example.org/unused' }),
    el('a', [text(label)], { href })
  ]);
  assert.deepEqual(copy(' ' + label, fragment), {
    'text/plain': ' ' + label,
    'text/html': wrap('span', ' <a href="https://example.org/">&lt;script&gt;</a>')
  });
});

test('editing, empty selections and existing copy handlers stay native', () => {
  assert.equal(copy(''), null);
  for (const overrides of [
    { target: { isContentEditable: true } },
    { target: { closest: () => true } },
    { defaultPrevented: true },
    { clipboardData: null }
  ])
    assert.equal(copy('page', undefined, undefined, overrides), null);
});

test('a dark chat never sets a foreground or background on a partial inline selection', () => {
  const selected = el('span', [
    el('em', [text('words')], { style: 'color:white;background:black' })
  ]);
  assert.deepEqual(copy('words', selected), {
    'text/plain': 'words',
    'text/html': wrap('span', '<em>words</em>')
  });
  assert.deepEqual(copy('words'), { 'text/plain': 'words' });
});

test('the table handle offers the same safe HTML as selecting the whole table', () => {
  const table = el('table', [
    el('thead', [el('tr', [el('th', [text('A')]), el('th', [text('B')])])]),
    el('tbody', [
      el('tr', [
        el('td', [el('strong', [text('On')])]),
        el('td', [el('a', [text('More')], { href: 'https://example.org/', onclick: 'bad()' })])
      ])
    ])
  ]);
  const fragment = el('div', [table]);
  const plain = 'A\tB\nOn\tMore';
  const wrapper = {
    tagName: 'DIV',
    innerText: plain,
    isConnected: true,
    matches: (selector: string) => selector === '.markdown-table',
    querySelector: () => ({
      ownerDocument: {
        createRange: () => ({
          selectNode() {},
          cloneContents: () => ({ ...fragment, nodeType: 11 }),
          commonAncestorContainer: fragment
        })
      }
    })
  };
  const choice = () => choicesFor(wrapper as unknown as HTMLElement)[0];
  const html = copy(plain, fragment)?.['text/html'];
  assert.match(html!, /<th>A<\/th>/);
  assert.match(html!, /<strong>On<\/strong>/);
  assert.doesNotMatch(html!, /onclick/);
  const passage = choice();
  assert.equal(passage.label, 'Table');
  assert.equal(passage.text, plain);
  assert.equal(passage.clipboardHtml?.(), html);
  wrapper.isConnected = false;
  assert.equal(passage.clipboardHtml?.(), undefined);
  wrapper.isConnected = true;
  wrapper.innerText = 'A\tB\nOn';
  assert.equal(choice().clipboardHtml?.(), undefined);
});

test('Copy offers both formats together and falls back when rich writes fail', async () => {
  const plain = 'A\tB';
  const html = '<table><tr><th>A</th><th>B</th></tr></table>';
  class Item {
    constructor(publicData: Record<string, Blob>) {
      this.data = publicData;
    }
    data: Record<string, Blob>;
  }
  const items: Item[] = [];
  const fallback: string[] = [];
  const clipboard = {
    async write(batch: Item[]) {
      items.push(...batch);
      if (items.length > 1) throw new Error('Unsupported');
    },
    async writeText(value: string) {
      fallback.push(value);
    }
  };
  const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  const item = Object.getOwnPropertyDescriptor(globalThis, 'ClipboardItem');
  try {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: clipboard });
    Object.defineProperty(globalThis, 'ClipboardItem', { configurable: true, value: Item });
    await writeClipboard(plain, html);
    assert.equal(items.length, 1);
    assert.equal(await items[0].data['text/html'].text(), html);
    assert.equal(await items[0].data['text/plain'].text(), plain);
    assert.deepEqual(fallback, []);
    await writeClipboard(plain, html);
    await writeClipboard('Paragraph');
    assert.deepEqual(fallback, [plain, 'Paragraph']);
  } finally {
    if (original) Object.defineProperty(navigator, 'clipboard', original);
    else Reflect.deleteProperty(navigator, 'clipboard');
    if (item) Object.defineProperty(globalThis, 'ClipboardItem', item);
    else Reflect.deleteProperty(globalThis, 'ClipboardItem');
  }
});
