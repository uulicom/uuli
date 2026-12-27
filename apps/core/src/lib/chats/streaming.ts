import { creationTitle } from './creations.ts';

type Part = { prose: string } | { file: string; title: string };

// The live snapshot can end anywhere, even halfway through the opening fence.
// Only send prose to Markdown. The saved answer owns preview validation and code.
export function streamingParts(draft: string): Part[] {
  const parts: Part[] = [];
  const lines = draft.replace(/\r/g, '').split('\n');
  let from = 0;
  function prose(end: number) {
    const text = lines.slice(from, end).join('\n');
    if (text.trim()) parts.push({ prose: text });
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trimStart();
    if (
      i === lines.length - 1 &&
      (/^(?:`{1,2}|~{1,2})$/.test(line) ||
        (line.startsWith('<') &&
          ['<!doctype', '<html', '<svg', '<?xml'].some((start) =>
            start.startsWith(line.toLowerCase())
          )))
    ) {
      prose(i);
      return parts;
    }
    const fence = /^(`{3,}|~{3,})\s*([^\s`]*)/.exec(line);
    // Some providers start a document before adding the Markdown fence.
    if (!fence && !/^<(?:!doctype\b|html\b|svg\b|\?xml\b)/i.test(line)) continue;
    prose(i);
    const first = fence ? i + 1 : i;
    if (fence) {
      for (i = first; i < lines.length; i++) {
        const end = lines[i].trim();
        if (end.startsWith(fence[1]) && /^(?:`+|~+)$/.test(end)) break;
      }
    } else i = lines.length;
    const head = lines
      .slice(first, Math.min(i, first + 40))
      .join('\n')
      .slice(0, 4096);
    const lang = fence?.[2].toLowerCase();
    const page =
      /^(?:html|htm|text\/html)$/.test(lang ?? '') || /^\s*<(?:!doctype|html)\b/i.test(head);
    const drawing =
      lang === 'svg' || lang === 'image/svg+xml' || /^\s*(?:<\?xml[^>]*>\s*)?<svg\b/i.test(head);
    const file = drawing ? 'Drawing' : page ? 'Web page' : 'File';
    parts.push({ file, title: page || drawing ? creationTitle(head) : '' });
    from = i + 1;
  }
  prose(lines.length);
  return parts;
}
