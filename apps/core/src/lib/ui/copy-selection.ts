// Copy the meaning of a selection. The app receiving it chooses its own colours.
const inline = /^(a|b|strong|i|em|u|s|del|code|pre|sub|sup|kbd)$/;
const blocks = /^(div|p|h[1-6]|blockquote|ul|ol|li|table|thead|tbody|tfoot|tr|th|td)$/;
const escape = (s: string) =>
  s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');

function wrap(el: Element, body: string, selectedText = el.textContent) {
  const tag = el.localName;
  if (tag === 'br' || tag === 'hr') return `<${tag}>`;
  if (!inline.test(tag) && !blocks.test(tag)) return body;
  if (tag === 'a') {
    if (!selectedText?.trim()) return body;
    const href = el.getAttribute('href');
    return href && /^https?:\/\//i.test(href) ? `<a href="${escape(href)}">${body}</a>` : body;
  }
  const start = tag === 'ol' && el.getAttribute('start');
  const attr = start && /^\d+$/.test(start) ? ` start="${start}"` : '';
  return `<${tag}${attr}>${body}</${tag}>`;
}

function markup(node: Node): string {
  if (node.nodeType === 3) return escape(node.textContent ?? '');
  const body = Array.from(node.childNodes, markup).join('');
  return node.nodeType === 1 ? wrap(node as Element, body) : body;
}

export function tableClipboardHtml(table: HTMLTableElement, text: string) {
  const range = table.ownerDocument.createRange();
  range.selectNode(table);
  const html = formatted(range, text);
  return html && forClipboard(html);
}

export async function writeClipboard(text: string, html?: string) {
  const clipboard = navigator.clipboard;
  if (html && clipboard.write && typeof ClipboardItem !== 'undefined') {
    try {
      await clipboard.write([
        new ClipboardItem({
          'text/html': new Blob([html], { type: 'text/html' }),
          'text/plain': new Blob([text], { type: 'text/plain' })
        })
      ]);
      return;
    } catch {
      // Some webviews allow only plain text writes.
    }
  }
  await clipboard.writeText(text);
}

function formatted(range: Range, text: string) {
  const fragment = range.cloneContents();
  // A range can contain hidden or unselectable text. Only offer HTML when the words agree.
  if (fragment.textContent?.replace(/\s/g, '') !== text.replace(/\s/g, '')) return;
  let html = markup(fragment);
  // A selection inside a link or a code block omits its enclosing tags from the fragment.
  const root = range.commonAncestorContainer;
  let parent = root.nodeType === 1 ? (root as Element) : root.parentElement;
  while (parent) {
    const tag = parent.localName;
    if (!inline.test(tag) && !/^(span|ul|ol|table|thead|tbody|tfoot|tr)$/.test(tag)) break;
    html = wrap(parent, html, text);
    parent = parent.parentElement;
  }
  // A multiline message can rely on white-space: pre-wrap for its breaks.
  if (text.includes('\n')) {
    if (!/<(br|pre|div|p|li|tr|blockquote|h[1-6])>/.test(html)) return;
    if (html.replace(/<pre>.*?<\/pre>|<br>\n/gs, '').includes('\n')) return;
  }
  return html.includes('<') ? html : undefined;
}

// WKWebView serializes HTML using the source document's colour scheme. Without an
// explicit inherited colour, WebKit adds white text to dark-mode selections.
// Keep inline selections inline so pasting part of a sentence doesn't split it.
function forClipboard(html: string) {
  const tag =
    /<(?:div|p|h[1-6]|blockquote|ul|ol|li|table|thead|tbody|tfoot|tr|th|td|pre|hr)\b/.test(html)
      ? 'div'
      : 'span';
  return `<${tag} style="color: inherit; caret-color: auto; background-color: transparent">${html}</${tag}>`;
}

export function copySelection(event: ClipboardEvent & { currentTarget: Document }) {
  const data = event.clipboardData;
  const target = event.target as HTMLElement | null;
  if (
    event.defaultPrevented ||
    !data ||
    target?.isContentEditable ||
    target?.closest?.('input, textarea, select')
  )
    return;
  const selection = event.currentTarget.getSelection();
  if (!selection || selection.isCollapsed) return;
  const text = selection.toString();
  if (!text) return;
  data.setData('text/plain', text);
  event.preventDefault();
  if (selection.rangeCount === 1) {
    const html = formatted(selection.getRangeAt(0), text);
    if (html) data.setData('text/html', forClipboard(html));
  }
}
