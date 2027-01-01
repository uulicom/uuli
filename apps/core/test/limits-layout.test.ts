// The Limits card lays out by its own width, so a wide sidebar never pushes a reset time out of it.
// There is no browser here: this reads the component's grid rules and adds up what they need.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parseCss } from 'svelte/compiler';

const source = readFileSync(new URL('../src/lib/usage/LimitsView.svelte', import.meta.url), 'utf8');
const css = /<style>([\s\S]*)<\/style>/.exec(source)![1];
const REM = 16;

type Nodes = ReturnType<typeof parseCss>['children'];
/** The declarations that apply to one class when the window and the card's inside are this wide. */
function styles(name: string, view: number, inside: number) {
  const found: Record<string, string> = {};
  const visit = (nodes: Nodes) => {
    for (const node of nodes) {
      if (node.type === 'Atrule') {
        const query = /^\(width (<|>=) ([\d.]+)rem\)$/.exec(node.prelude.trim());
        assert.ok(query && node.block, 'a query this test cannot read: ' + node.prelude);
        const width = node.name === 'container' ? inside : view;
        const edge = Number(query[2]) * REM;
        if (query[1] === '<' ? width < edge : width >= edge) visit(node.block.children as Nodes);
      } else if (css.slice(node.prelude.start, node.prelude.end).trim() === '.' + name)
        for (const line of node.block.children)
          if (line.type === 'Declaration') found[line.property] = line.value;
    }
  };
  visit(parseCss(css).children);
  return found;
}

/** The least each column can be, in px. */
const columns = (template: string) =>
  template.match(/minmax\([^)]*\)|\S+/g)!.map((track) => {
    const least = /^minmax\(([^,]+),/.exec(track)?.[1] ?? track;
    assert.match(least, /^(0|[\d.]+rem)$/);
    return parseFloat(least) * REM;
  });
const gap = (name: string) =>
  (Number(new RegExp(`class="${name} [^"]*gap-x-(\\d+)`).exec(source)![1]) / 4) * REM;
const sum = (sizes: number[], space: number) =>
  sizes.reduce((a, b) => a + b, 0) + space * (sizes.length - 1);

/** What the page, the sheet and the card's padding leave inside the card (Page.svelte, `wide`). */
function room(view: number, sidebar: number) {
  const sheet = view < 640 ? view : view - sidebar - 6;
  const wide = view >= 768;
  return Math.min(sheet, 76 * REM) - (wide ? 72 : 48) - (wide ? 48 : 40) - 2;
}

function layout(view: number, inside: number) {
  const profile = columns(styles('profile', view, inside)['grid-template-columns']);
  const beside = profile.length > 1;
  // Beside the name, which takes up to 15rem, or under it with the whole card.
  const space = beside ? inside - 15 * REM - gap('profile') : inside;
  const line = columns(styles('window', view, inside)['grid-template-columns']);
  return { beside, line, space, needs: sum(line, gap('window')) };
}

for (const [view, sidebar, beside, across] of [
  [860, 430, false, false],
  [1026, 356, false, true],
  [1060, 356, false, true],
  [1280, 560, false, true],
  [1280, 356, true, true],
  [1920, 356, true, true],
  [640, 320, false, false],
  [320, 0, false, false]
] as const)
  test(`limits fit a ${view}px window with a ${sidebar}px sidebar`, () => {
    const got = layout(view, room(view, sidebar));
    assert.ok(got.needs <= got.space, `needs ${got.needs}px of ${got.space}px`);
    assert.equal(got.beside, beside);
    assert.equal(got.line.length, across ? 4 : 3);
  });

test('a limit line fits at every card width, whatever the window', () => {
  for (const view of [320, 860, 1280, 1920])
    for (let inside = 210; inside <= 1094; inside++) {
      const { needs, space, line } = layout(view, inside);
      assert.ok(needs <= space, `${inside}px inside a ${view}px window needs ${needs}px`);
      // With three columns the reset takes its own line, and it may always wrap rather than clip.
      const reset = styles('reset', view, inside);
      assert.equal(reset['grid-column'], line.length === 4 ? 'auto' : '2 / -1');
      assert.equal(reset['overflow-wrap'], 'anywhere');
      assert.equal(reset['white-space'] ?? reset['overflow'], undefined);
    }
});

test('the card is the container its rows measure', () => {
  assert.equal(styles('limits', 1280, 600)['container-type'], 'inline-size');
  assert.match(source, /<section class="limits card /);
  assert.doesNotMatch(css, /@media/);
});
