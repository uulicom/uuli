// Match the visible text across inline Markdown without changing Svelte's DOM.
export function occurrences(text: string, query: string) {
  if (!query.trim()) return [];
  const literal = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return Array.from(text.matchAll(new RegExp(literal, 'giu')), (m) => m.index);
}

export function findRanges(view: HTMLElement, query: string) {
  const ranges: Range[] = [];
  if (!query.trim()) return ranges;
  for (const body of view.querySelectorAll('[data-find-text], .copyable:not(textarea)')) {
    if (body.parentElement?.closest('[data-find-text],.copyable') || !body.getClientRects().length)
      continue;
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
    const nodes: { node: Text; start: number }[] = [];
    let text = '';
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (!n.nodeValue || n.parentElement?.closest('.sr-only,[hidden],button')) continue;
      nodes.push({ node: n as Text, start: text.length });
      text += n.nodeValue;
    }
    let i = 0;
    for (const start of occurrences(text, query)) {
      const end = start + query.length;
      while (nodes[i + 1]?.start <= start) i++;
      const range = new Range();
      range.setStart(nodes[i].node, start - nodes[i].start);
      while (nodes[i + 1]?.start < end) i++;
      range.setEnd(nodes[i].node, end - nodes[i].start);
      ranges.push(range);
    }
  }
  return ranges;
}

export function promptIndex(positions: number[], direction: number, selected: number) {
  if (selected >= 0) return Math.max(0, Math.min(positions.length, selected + direction));
  const next = positions.findIndex((top) => top > 2);
  const at = next < 0 ? positions.length : next;
  return direction > 0 ? at : Math.max(0, at - (Math.abs(positions[at - 1]) <= 2 ? 2 : 1));
}
