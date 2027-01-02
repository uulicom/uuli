// Markdown on screen: chat answers and drafts read as formatted text, and nothing in them ever runs
// as HTML.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  answerParts,
  displayParts,
  plainText,
  renderFilePreview,
  renderMarkdown
} from '../src/lib/ui/markdown.ts';

test('a table becomes a table, its cells read their marks, a short row is filled', () => {
  const html = renderMarkdown(
    'What you have:\n\n| Part | State |\n|---|:--:|\n| **Home** | done |\n| List |\n\nThat is all.'
  );
  assert.match(html, /<p>What you have:<\/p>/);
  assert.match(
    html,
    /<div class="markdown-table" tabindex="0" role="region" aria-label="Table"><table><thead><tr><th>Part<\/th><th>State<\/th><\/tr><\/thead>/
  );
  assert.match(html, /<tr><td><strong>Home<\/strong><\/td><td>done<\/td><\/tr>/);
  assert.match(html, /<tr><td>List<\/td><td><\/td><\/tr><\/tbody><\/table><\/div>/);
  assert.match(html, /<p>That is all\.<\/p>$/);
});

test('lists nest by indent, and a numbered list carries on over blank lines', () => {
  const nested = renderMarkdown('- one\n  - one a\n  - one b\n- two');
  assert.equal(nested, '<ul><li>one<ul><li>one a</li><li>one b</li></ul></li><li>two</li></ul>');
  const numbered = renderMarkdown('1. First\n\n2. Second\n\n3. Third\n\nDone.');
  assert.equal(numbered, '<ol><li>First</li><li>Second</li><li>Third</li></ol><p>Done.</p>');
  assert.match(renderMarkdown('3. Third\n4. Fourth'), /^<ol start="3">/);
});

test('headings, code, quotes and rules', () => {
  const html = renderMarkdown(
    '# Halden\n### Next\n```\nconst a = 1 < 2;\n```\n> said plainly\n> twice\n\n---\nUse `npm run dev` here.'
  );
  assert.match(html, /<h3>Halden<\/h3><h4>Next<\/h4>/);
  assert.match(
    html,
    /<pre tabindex="0" role="region" aria-label="Code"><code>const a = 1 &lt; 2;<\/code><\/pre>/
  );
  assert.match(html, /<blockquote>said plainly<br>twice<\/blockquote>/);
  assert.match(html, /<hr>/);
  assert.match(html, /<p>Use <code>npm run dev<\/code> here\.<\/p>/);
  // Marks inside inline code stay as typed.
  assert.match(renderMarkdown('`**not bold**`'), /<code>\*\*not bold\*\*<\/code>/);
});

test('nothing in an answer runs: HTML is text, and only web links are links', () => {
  const html = renderMarkdown(
    '<script>alert(1)</script>\n\n[site](https://example.com/a?b=1) and [bad](javascript:alert(1))\n\n| <img src=x onerror=alert(1)> |\n|---|'
  );
  assert.ok(!/<script|<img/.test(html));
  assert.match(html, /&lt;script&gt;/);
  assert.match(
    html,
    /<a href="https:\/\/example\.com\/a\?b=1" target="_blank" rel="noopener noreferrer">site<\/a>/
  );
  assert.ok(!html.includes('href="javascript'), 'a javascript: link stays text');
});

test('spoken, the marks are gone', () => {
  assert.equal(
    plainText('## Halden\n\n- **Fast** builds\n- `npm` runs\n\n| A | B |\n|---|---|\n| 1 | 2 |'),
    'Halden\n\nFast builds\nnpm runs\n\n A B \n\n 1 2'
  );
});

test('a list item keeps the paragraph and the code indented under it', () => {
  assert.equal(
    renderMarkdown('1. **First**\n\n   Detail.\n\n2. **Second**'),
    '<ol><li><strong>First</strong><p>Detail.</p></li><li><strong>Second</strong></li></ol>'
  );
  const html = renderMarkdown('1. Run:\n\n   ```sh\n   npm i\n   ```\n\n2. Then open it');
  assert.match(
    html,
    /^<ol><li>Run:<pre [^>]*><code class="language-sh">npm i<\/code><\/pre><\/li><li>Then open it<\/li><\/ol>$/
  );
  // A deeper paragraph stays with the nested item.
  assert.equal(
    renderMarkdown('- one\n  - one a\n\n    more on a\n- two'),
    '<ul><li>one<ul><li>one a<p>more on a</p></li></ul></li><li>two</li></ul>'
  );
});

test('bold can hold italics, and three stars are both', () => {
  assert.equal(
    renderMarkdown('**a *b* c** and ***d***'),
    '<p><strong>a <em>b</em> c</strong> and <strong><em>d</em></strong></p>'
  );
  assert.equal(renderMarkdown('2 * 3 * 4'), '<p>2 * 3 * 4</p>');
  assert.equal(
    renderMarkdown('It broke when **`format` moved into *options***. It is ***a quick fix***.'),
    '<p>It broke when <strong><code>format</code> moved into <em>options</em></strong>. It is <strong><em>a quick fix</em></strong>.</p>'
  );
  assert.equal(
    renderMarkdown('*an italic with **bold** inside*'),
    '<p><em>an italic with <strong>bold</strong> inside</em></p>'
  );
});

test('a table needs a rule with as many cells as its first row', () => {
  assert.equal(renderMarkdown('Pick A | B\n---\nnext'), '<p>Pick A | B</p><hr><p>next</p>');
});

test('code names its language and is coloured; unknown or unnamed code is plain', () => {
  const ts = renderMarkdown('```ts\nconst a: string = "<b>";\n```');
  assert.match(ts, /<code class="language-ts"><span class="hljs-keyword">const<\/span>/);
  assert.match(ts, /&lt;b&gt;/);
  assert.ok(!ts.includes('<b>'), "the code's own HTML stays text");
  assert.match(renderMarkdown('```\nconst a = 1;\n```'), /<code>const a = 1;<\/code>/);
  assert.match(renderMarkdown('```klingon\nqapla\n```'), /<code>qapla<\/code>/);
  // A language name cannot carry markup into the class.
  assert.ok(!renderMarkdown('```"><img>\nx\n```').includes('<img'));
});

test('a link address cannot open a tag or leave its quotes, and an image is only a link', () => {
  const quote = renderMarkdown('[a](https://e.com/x"onmouseover="alert(1))');
  assert.ok(!quote.includes('" onmouseover') && !/"onmouseover="/.test(quote));
  assert.match(quote, /href="https:\/\/e\.com\/x&quot;onmouseover=&quot;alert\(1"/);
  const starred = renderMarkdown('[a](https://e.com/(*b*) and [*c*](https://e.com)');
  assert.match(starred, /href="https:\/\/e\.com\/\(\*b\*"/);
  assert.match(starred, /<a href="https:\/\/e\.com"[^>]*><em>c<\/em><\/a>/);
  const image = renderMarkdown('![a photo](https://e.com/p.png)');
  assert.ok(!image.includes('<img'));
  assert.match(
    image,
    /^<p><a href="https:\/\/e\.com\/p\.png"[^>]*>a photo<\/a> <span class="link-address">\(e\.com\/p\.png\)<\/span><\/p>$/
  );
  assert.match(
    renderMarkdown('[`npm` docs](https://e.com)'),
    /<a [^>]*><code>npm<\/code> docs<\/a>/
  );
});

test('kept on the list, an answer loses its italics and rules too', () => {
  assert.equal(
    plainText('Some *italic*, **bold** and ***both***\n\n***\n\n--force stays'),
    'Some italic, bold and both\n\n\n\n--force stays'
  );
});

test('a bare web address is a link, without the punctuation after it', () => {
  const html = renderMarkdown(
    'I made you a sheet: https://docs.example.com/spreadsheets/d/1a_B2c_D3e/edit.\n\nOr see (https://example.com/a_b_c), and "https://example.com/q?x=1&y=2".'
  );
  assert.match(
    html,
    /sheet: <a href="https:\/\/docs\.example\.com\/spreadsheets\/d\/1a_B2c_D3e\/edit" target="_blank" rel="noopener noreferrer">https:\/\/docs\.example\.com\/spreadsheets\/d\/1a_B2c_D3e\/edit<\/a>\.<\/p>/
  );
  assert.match(
    html,
    /\(<a href="https:\/\/example\.com\/a_b_c"[^>]*>https:\/\/example\.com\/a_b_c<\/a>\)/
  );
  assert.match(html, /<a href="https:\/\/example\.com\/q\?x=1&amp;y=2"[^>]*>[^<]*<\/a>&quot;/);
  assert.doesNotMatch(html, /<em>/, 'an underscore inside an address is not italics');
});

test('a Markdown link shows its words, keeps their marks, and holds no link inside', () => {
  const html = renderMarkdown(
    'Here is [**Garden plan** for https://example.com](https://docs.example.com/plan_v2).'
  );
  assert.equal(
    html,
    '<p>Here is <a href="https://docs.example.com/plan_v2" target="_blank" rel="noopener noreferrer"><strong>Garden plan</strong> for https://example.com</a> <span class="link-address">(docs.example.com/plan_v2)</span>.</p>'
  );
  assert.equal(
    renderMarkdown('`https://example.com` stays code'),
    '<p><code>https://example.com</code> stays code</p>'
  );
});

test('lines in one paragraph never run together, and bold-led lines are each a paragraph', () => {
  const toast = renderMarkdown('Muito obrigada pela família.\nA Dana é maravilhosa.');
  assert.equal(toast, '<p>Muito obrigada pela família.<br>\nA Dana é maravilhosa.</p>');
  // Text read off the page keeps a space between the two lines.
  assert.match(toast.replace(/<[^>]+>/g, '').replace(/\s+/g, ' '), /família\. A Dana/);
  const plan = renderMarkdown('**Monday:** 15 minutes.\n**Tuesday:** Lesson at 8 PM.');
  assert.equal(
    plan,
    '<p><strong>Monday:</strong> 15 minutes.</p><p><strong>Tuesday:</strong> Lesson at 8 PM.</p>'
  );
  // A paragraph with one bold line among plain ones keeps its line breaks.
  assert.match(
    renderMarkdown('**Note:** one\nand two'),
    /^<p><strong>Note:<\/strong> one<br>\nand two<\/p>$/
  );
});

// A link with no address showed as raw "[Bunny pattern](#)".
test('a link with no web address shows its words only, never as a link', () => {
  assert.equal(
    renderMarkdown('Try [Bunny pattern](#) or [the **shop**]().'),
    '<p>Try Bunny pattern or the <strong>shop</strong>.</p>'
  );
  assert.equal(renderMarkdown('[Run me](javascript:alert(1))'), '<p>Run me)</p>');
});

test('a page link shows its address beside its words: short, no query, never twice', () => {
  const html = renderMarkdown(
    'See [Bench grinders](https://www.tools.example/sch/bench-grinder?sort=price&page=2).'
  );
  assert.match(
    html,
    /<a href="https:\/\/www\.tools\.example\/sch\/bench-grinder\?sort=price&amp;page=2"[^>]*>Bench grinders<\/a> <span class="link-address">\(tools\.example\/sch\/bench-grinder\)<\/span>/
  );
  const long = renderMarkdown(`[Notes](https://notes.example/${'a'.repeat(30)}/${'b'.repeat(30)})`);
  assert.match(long, /<span class="link-address">\(notes\.example\/a{30}\/b{2}…\)<\/span>/);
  assert.doesNotMatch(
    renderMarkdown('[https://tools.example/a](https://tools.example/a)'),
    /link-address/
  );
});

test('file previews format Markdown and keep embedded markup inert', () => {
  const html = renderFilePreview('~/New notes/Plan.MD', '# Garden\n\n- **Sow**\n\n<img src="bad">');
  assert.match(html, /<h3>Garden<\/h3>/);
  assert.ok(html.includes('<li><strong>Sow</strong></li>'));
  assert.ok(!html.includes('<img'));
  assert.ok(html.includes('&lt;img'));
});

test('code uses the filename for highlighting and never runs as markup', () => {
  for (const [ext, body] of [
    ['tsx', 'const n = 1'],
    ['py', 'def run(): pass'],
    ['js', 'let n = 1'],
    ['java', 'public class Test {}']
  ]) {
    assert.ok(renderFilePreview('test.' + ext, body).includes('hljs-keyword'), ext);
  }
  const html = renderFilePreview('site.html', '<script>alert(1)</script>');
  assert.ok(html.includes('hljs-tag'));
  assert.ok(!html.includes('<script>'));
});

test('plain, unknown and oversized files stay escaped and preserve whitespace', () => {
  for (const path of ['README', 'log.txt', 'file.unknown']) {
    const html = renderFilePreview(path, '# Title\n  <b>');
    assert.ok(html.includes('# Title\n  &lt;b&gt;'));
  }
  assert.ok(!renderFilePreview('large.md', '# ' + 'a'.repeat(200_000)).includes('<h3>'));
});

test('completed SVGs are separate from answer markup and source remains inert', () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"><text>Example</text></svg>';
  const parts = answerParts('First\n~~~svg\n' + svg + '\n~~~\nLast');
  assert.deepEqual(parts, [{ html: '<p>First</p>' }, { drawing: svg }, { html: '<p>Last</p>' }]);
  for (const s of [
    '~~~svg\n' + svg + '\n~~~junk',
    '~~~svg\n' + svg.replace('<svg', '<s<!-- -->vg') + '\n~~~',
    '~~~svg\n' + svg,
    '~~~svg\n' + svg + ' junk\n~~~',
    '~~~js\n' + svg + '\n~~~'
  ]) {
    const result = answerParts(s);
    assert.ok(result.every((p) => 'html' in p && !p.html.includes('<svg')));
  }
});

test('HTML previews need a closed document in a finished answer block and keep code inert', () => {
  const page =
    '<!doctype html>\n<html lang="en"><body><script>doSomething()</script></body></html>';
  const block = '~~~html\n' + page + '\n~~~';
  const parts = answerParts('Before\n' + block + '\nAfter');
  assert.equal(parts.length, 3);
  assert.ok('page' in parts[1] && parts[1].page === page && !parts[1].code.includes('<script>'));
  assert.ok(!renderMarkdown(block).includes('<script>'));
  for (const s of [
    page,
    block.slice(0, -3),
    block + 'junk',
    block.replace('html\n', 'js\n'),
    block.replace('</html>', ''),
    block.replace('<body>', 'a'.repeat(2097153)),
    '~~~html\n<button>Start</button>\n~~~'
  ]) {
    assert.ok(answerParts(s).every((p) => 'html' in p && !p.html.includes('<script>')));
  }
});

test('a finished, styled HTML card offers an offline preview without becoming a saved draft', () => {
  const card = `<div style="padding:20px">
<label><input type="radio" checked onchange="updateMode(this)">Build it for me</label>
<button id="action">Build with Auto →</button>
</div>
<script>
function updateMode(el){document.getElementById('action').textContent=el.value}
</script>`;
  const block = '~~~html\n' + card + '\n~~~';
  const [part] = answerParts(block);
  assert.ok('html' in part && part.fragment?.includes('<body>' + card + '</body></html>'));
  assert.ok(!part.html.includes('<script>'));
  assert.ok(!renderMarkdown(block).includes('<script>'));
  const mixed = 'Before\n' + block + '\nAfter\n~~~html\n<html>Saved</html>\n~~~';
  assert.equal(displayParts(mixed).at(-1)?.index, 1);
  assert.ok('page' in answerParts(mixed, false)[1]);
  for (const text of [
    card,
    block.slice(0, -3),
    block + 'junk',
    block.replace('html', 'js'),
    block.replace('html', ''),
    block.replace('</script>', ''),
    block.replace(card, '<button>Start</button>'),
    block.replace(card, '<html>' + card),
    block.replace(card, card + ' '.repeat(2097153))
  ]) {
    assert.ok(answerParts(text).every((p) => 'html' in p && !p.fragment));
  }
});
