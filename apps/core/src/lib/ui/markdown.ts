// Markdown on screen, for drafts and chat answers. Everything is escaped first, so nothing ever runs
// as HTML; then a small set of Markdown becomes plain tags, styled by the `markdown` recipe in
// app.css.
import hljs from 'highlight.js/lib/core';
import bash from 'highlight.js/lib/languages/bash';
import c from 'highlight.js/lib/languages/c';
import cpp from 'highlight.js/lib/languages/cpp';
import csharp from 'highlight.js/lib/languages/csharp';
import css from 'highlight.js/lib/languages/css';
import diff from 'highlight.js/lib/languages/diff';
import go from 'highlight.js/lib/languages/go';
import java from 'highlight.js/lib/languages/java';
import javascript from 'highlight.js/lib/languages/javascript';
import json from 'highlight.js/lib/languages/json';
import kotlin from 'highlight.js/lib/languages/kotlin';
import markdown from 'highlight.js/lib/languages/markdown';
import php from 'highlight.js/lib/languages/php';
import python from 'highlight.js/lib/languages/python';
import ruby from 'highlight.js/lib/languages/ruby';
import rust from 'highlight.js/lib/languages/rust';
import shell from 'highlight.js/lib/languages/shell';
import sql from 'highlight.js/lib/languages/sql';
import swift from 'highlight.js/lib/languages/swift';
import typescript from 'highlight.js/lib/languages/typescript';
import xml from 'highlight.js/lib/languages/xml';
import yaml from 'highlight.js/lib/languages/yaml';

// The languages an answer is likely to hold, bundled with the app: nothing is fetched. Each brings
// its usual short names (ts, js, sh, zsh, py, html, yml, rs, console); Svelte and Vue read as HTML.
for (const [name, lang] of Object.entries({
  bash,
  c,
  cpp,
  csharp,
  css,
  diff,
  go,
  java,
  javascript,
  json,
  kotlin,
  markdown,
  php,
  python,
  ruby,
  rust,
  shell,
  sql,
  swift,
  typescript,
  xml,
  yaml
}))
  hljs.registerLanguage(name, lang);
hljs.registerAliases(['svelte', 'vue'], { languageName: 'xml' });
hljs.registerAliases(['cts', 'mts', 'tsx'], { languageName: 'typescript' });
hljs.registerAliases(['cjs', 'mjs', 'jsx'], { languageName: 'javascript' });
hljs.registerAliases(['h', 'hpp', 'cc', 'cxx'], { languageName: 'cpp' });

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Bold and italics in text already escaped. `>` may open an italic: only a tag of ours ends in it. */
const marks = (s: string) =>
  s
    .replace(/(^|[\s(>])\*\*\*(?=\S)(.+?)(?<=\S)\*\*\*(?![*\w])/g, '$1<strong><em>$2</em></strong>')
    // Bold that ends on an italic ("**a *b***") closes on the last two stars.
    .replace(/\*\*(?=\S)(.+?\*?)(?<=\S)\*\*(?!\*)/g, '<strong>$1</strong>')
    .replace(/__([^_]+)__/g, '<strong>$1</strong>')
    .replace(/(^|[\s(>])\*(?=\S)([^*]+?)(?<=\S)\*/g, '$1<em>$2</em>')
    .replace(/(^|[\s(>])_([^_\s][^_]*)_/g, '$1<em>$2</em>');

const link = (href: string, text: string) =>
  `<a href="${href}" target="_blank" rel="noopener noreferrer">${text}</a>`;

/** The longest address shown beside a link's words. */
const ADDRESS_SHOWN = 48;

/**
 * A page's address as it shows beside the link's words: its site and path, no scheme, no "www.",
 * no query, cut short. The link itself keeps the whole address. `href` is already escaped.
 */
function shortAddress(href: string): string {
  const bare = href
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .replace(/[?#].*$/, '')
    .replace(/\/$/, '');
  return bare.length > ADDRESS_SHOWN ? `${bare.slice(0, ADDRESS_SHOWN - 1)}…` : bare;
}

/**
 * A Markdown link: its words, and beside them the page's address, so the person sees where it
 * goes (docs/decisions/2026-12-07_uuli-keeps-page-addresses-and-reads-pages-on-ask.md).
 */
function pageLink(href: string, words: string, raw: string): string {
  const shown = shortAddress(href);
  // Words that are already the address need it only once.
  const same = [href, shown].includes(raw.trim()) || shortAddress(raw.trim()) === shown;
  return same
    ? link(href, words)
    : `${link(href, words)} <span class="link-address">(${shown})</span>`;
}

/**
 * A bare web address, as an AI often writes one: up to the first space, without the punctuation
 * that ends the sentence after it, and without a closing bracket it did not open.
 */
function bareLink(url: string): { href: string; rest: string } {
  let href = url;
  let rest = '';
  for (;;) {
    const unopened =
      href.endsWith(')') && (href.match(/\(/g) ?? []).length < (href.match(/\)/g) ?? []).length;
    if (/[.,;:!?'"*_]$/.test(href) || unopened || href.endsWith('&quot;')) {
      const cut = href.endsWith('&quot;') ? 6 : 1;
      rest = href.slice(-cut) + rest;
      href = href.slice(0, -cut);
    } else break;
  }
  return { href, rest };
}

/**
 * One line's inline marks. Inline code and links are set aside first, so nothing inside code is
 * read as marks and nothing inside a link's address can open a tag. A Markdown link shows its
 * words with its address beside them; a bare address shows itself.
 */
function renderInline(s: string): string {
  const held: string[] = [];
  const hold = (html: string) => `\u0000${held.push(html) - 1}\u0000`;
  let out = esc(s.replace(/\u0000/g, ''))
    .replace(/`([^`]+)`/g, (_, c: string) => hold(`<code>${c}</code>`))
    // An image is never shown: its words become the link, so nothing loads by itself.
    .replace(/!?\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, text: string, href: string) =>
      hold(pageLink(href, marks(text), text))
    )
    // A link with no web address ("[Bunny pattern](#)") shows its words only.
    .replace(/!?\[([^\]]+)\]\((?!https?:\/\/)[^\s)]*\)/g, (_, text: string) => hold(marks(text)))
    .replace(/(^|[\s([]|&quot;)(https?:\/\/[^\s<\u0000]+)/g, (_, before: string, url: string) => {
      const { href, rest } = bareLink(url);
      return `${before}${hold(link(href, href))}${rest}`;
    });
  out = marks(out);
  // A held piece can hold another (code in a link's words), so restore until none is left.
  while (/\u0000\d+\u0000/.test(out))
    out = out.replace(/\u0000(\d+)\u0000/g, (_, i: string) => held[Number(i)] ?? '');
  return out;
}

// A diff fragment is always source text, even in an HTML or Markdown file.
export function highlightFragment(text: string, path: string) {
  const language = /\.([a-z0-9+#-]+)$/i.exec(path)?.[1].toLowerCase();
  if (text.length <= 2000 && language && hljs.getLanguage(language)) {
    try {
      return hljs.highlight(text, { language, ignoreIllegals: true }).value;
    } catch {
      // Use escaped text if a grammar cannot parse a partial line.
    }
  }
  return esc(text);
}

/** A code block, coloured when its fence names a language this file knows. */
function codeBlock(body: string, lang: string): string {
  let html = esc(body);
  let cls = '';
  if (lang && hljs.getLanguage(lang)) {
    try {
      html = hljs.highlight(body, { language: lang, ignoreIllegals: true }).value;
      cls = ` class="language-${lang.replace(/[^a-z0-9+#-]/g, '')}"`;
    } catch {
      // A language that fails on this text shows it plain.
    }
  }
  return `<pre tabindex="0" role="region" aria-label="Code"><code${cls}>${html}</code></pre>`;
}

const cells = (row: string) =>
  row
    .trim()
    .replace(/^\||\|$/g, '')
    .split('|')
    .map((c) => c.trim());
const isTableRule = (row: string) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(row);
/** A table opens with a row of cells and a rule with as many: "Pick A | B" over "---" is not one. */
const opensTable = (row: string, rule: string | undefined) =>
  row.includes('|') &&
  rule !== undefined &&
  isTableRule(rule) &&
  cells(row).length === cells(rule).length;

const ITEM = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
/** A line that opens with words in bold: "**Monday:** 15 minutes". */
const BOLD_LEAD = /^\s*(\*\*|__)\S.*?\1/;
const FENCE = /^(\s*)(```|~~~)\s*([^\s`]*)/;
const indentOf = (line: string) => (/^\s*/.exec(line)?.[0] ?? '').replace(/\t/g, '  ').length;

/** Markdown as safe HTML. */
export function renderMarkdown(md: string): string {
  return render(md);
}
type Part =
  { html: string; fragment?: string } | { drawing: string } | { page: string; code: string };
export function answerParts(md: string, highlight = true): Part[] {
  const parts: Part[] = [];
  const html = render(md, parts, highlight);
  if (html) parts.push({ html });
  return parts;
}
// Before fragment previews, consecutive prose and snippets occupied one slot.
// Saved creations use that slot count in their IDs and restore links.
export function displayParts(md: string) {
  let index = -1;
  let prose = false;
  return answerParts(md).map((part) => {
    if (!prose || !('html' in part)) index++;
    prose = 'html' in part;
    return { part, index };
  });
}

function fragmentPage(source: string) {
  const wrapper = '<!doctype html><html><head><meta charset="utf-8"></head><body>';
  const end = '</body></html>';
  if (source.length + wrapper.length + end.length > 2 * 1024 * 1024) return;
  // Require a UI container and styling or interaction. Leave small code samples alone.
  const script = source.search(/<script\b/i);
  if (script >= 0 && !/<\/script>\s*$/i.test(source)) return;
  const markup = script < 0 ? source : source.slice(0, script);
  if (
    !/^\s*<(div|main|section|article|form|figure|style)(?:\s|>)/i.test(markup) ||
    /<\/?(?:html|head|body)\b|<!doctype/i.test(source) ||
    (script < 0 && !/<style\b|\s(?:style|on\w+)\s*=/i.test(markup)) ||
    !/<\/(?:div|main|section|article|form|figure)>\s*$/i.test(markup)
  )
    return;
  return wrapper + source + end;
}

type LiveBlock = { html: string } | { header: string; rows: string[] };
type LiveRender = { blocks: LiveBlock[]; inline: typeof renderInline; complete: boolean };

// One cache per mounted prose section. Keep only lines and cells in the latest snapshot.
export function streamingMarkdown() {
  let previous = new Map<string, string>();
  return (md: string, complete = false) => {
    const blocks: LiveBlock[] = [];
    const current = new Map<string, string>();
    function inline(text: string) {
      const html = previous.get(text) ?? current.get(text) ?? renderInline(text);
      current.set(text, html);
      return html;
    }
    render(md, undefined, false, { blocks, inline, complete });
    previous = current;
    return blocks;
  };
}

// A ChatGPT preview reference is opaque text here. Never load its path or link its payload.
const previewStart = '\uE200visualize\uE202';
function previewFallback(line: string, streaming: boolean) {
  const start = line.lastIndexOf('\uE200');
  if (start < 0) return line;
  if (streaming && previewStart.startsWith(line.slice(start))) line = line.slice(0, start);
  return line.replace(/\uE200visualize\uE202[^\uE201\n]*(\uE201|$)/gm, (_, end) =>
    !end && streaming ? '' : 'Preview unavailable. Ask for a self-contained HTML preview.'
  );
}

function render(md: string, parts?: Part[], highlight = true, live?: LiveRender): string {
  const inline = live?.inline ?? renderInline;
  const lines = md.replace(/\r/g, '').split('\n');
  const proseLine = (raw: string) =>
    parts || live ? previewFallback(raw, !!live && !live.complete) : raw;
  const out: string[] = [];
  // Only split at top level. Lists can span blank lines and contain paragraphs.
  const emit = () => {
    if (live && out.length) live.blocks.push({ html: out.splice(0).join('') });
  };
  let para: string[] = [];
  // Open lists, innermost last: each with its kind and the indent it started at.
  const lists: { kind: 'ul' | 'ol'; indent: number }[] = [];
  // A paragraph open inside the current list item, and whether the line before was blank.
  let itemPara = false;
  let afterBlank = false;
  const closeItemPara = () => {
    if (itemPara) out.push('</p>');
    itemPara = false;
  };
  // A line break keeps a newline after it, so text read from the page (a screen reader, a copy)
  // never runs two lines together. Lines that each open in bold ("**Monday:** ...") are each a
  // paragraph of their own.
  const flushPara = () => {
    if (para.length > 1 && para.every((l) => BOLD_LEAD.test(l)))
      for (const l of para) out.push(`<p>${inline(l)}</p>`);
    else if (para.length) out.push(`<p>${para.map(inline).join('<br>\n')}</p>`);
    if (para.length) emit();
    para = [];
  };
  const closeLists = (to = 0) => {
    closeItemPara();
    while (lists.length > to) out.push(`</li></${lists.pop()!.kind}>`);
    if (!to) emit();
  };
  const closeAll = () => {
    flushPara();
    closeLists();
  };
  /** Under an open list, a line indented past the outer list belongs to an item. */
  const underItem = (indent: number) => lists.length > 0 && indent > lists[0].indent;
  /** Close the lists nested deeper than a line at this indent, so it joins the item it sits under. */
  const toItemAt = (indent: number) => {
    while (lists.length > 1 && indent <= lists[lists.length - 1].indent)
      closeLists(lists.length - 1);
  };

  for (let i = 0; i < lines.length; i++) {
    if (!lists.length && !para.length) emit();
    const line = proseLine(lines[i].trimEnd());
    const wasBlank = afterBlank;
    afterBlank = false;
    // A fenced code block runs to its closing fence, kept exactly. Indented under a list item, it
    // stays in the item, its lines moved left by the fence's indent.
    const fence = FENCE.exec(line);
    if (fence) {
      const indent = indentOf(line);
      const inItem = underItem(indent);
      if (inItem) {
        closeItemPara();
        toItemAt(indent);
      } else closeAll();
      const body: string[] = [];
      for (i++; i < lines.length && !lines[i].trim().startsWith(fence[2]); i++)
        body.push(inItem ? lines[i].replace(new RegExp(`^ {0,${indent}}`), '') : lines[i]);
      const source = body.join('\n');
      const language = fence[3].toLowerCase();
      if (
        parts &&
        !inItem &&
        i < lines.length &&
        lines[i].trim() === fence[2] &&
        /^(?:svg|xml|image\/svg\+xml|html|)$/.test(language) &&
        source.length <= 1_000_000 &&
        /^\s*(?:<\?xml[^>]*>\s*)?<svg\b[\s\S]*<\/svg>\s*$/i.test(source)
      ) {
        if (out.length) parts.push({ html: out.splice(0).join('') });
        parts.push({ drawing: source });
      } else if (
        parts &&
        !inItem &&
        i < lines.length &&
        lines[i].trim() === fence[2] &&
        /^(?:html|htm|text\/html|)$/.test(language) &&
        source.length <= 2 * 1024 * 1024 &&
        /^\s*(?:<!doctype\s+html\s*>\s*)?<html(?:\s[^>]*)?>[\s\S]*<\/html>\s*$/i.test(source)
      ) {
        if (out.length) parts.push({ html: out.splice(0).join('') });
        // Draft cards render the preview directly, so highlight source only on demand.
        parts.push({
          page: source,
          get code() {
            return highlight ? codeBlock(source, language) : '';
          }
        });
      } else {
        const fragment =
          parts &&
          highlight &&
          !inItem &&
          lines[i]?.trim() === fence[2] &&
          /^(?:html|htm|text\/html)$/.test(language)
            ? fragmentPage(source)
            : undefined;
        const html = codeBlock(source, highlight ? language : '');
        if (parts && fragment) {
          if (out.length) parts.push({ html: out.splice(0).join('') });
          parts.push({ html, fragment });
        } else out.push(html);
      }
      continue;
    }
    // A table: a row of cells, then its rule (|---|---|), then rows.
    if (opensTable(line, lines[i + 1])) {
      closeAll();
      const head = cells(line);
      const header = head.map((c) => `<th>${inline(c)}</th>`).join('');
      const rows: string[] = [];
      for (i += 2; i < lines.length && lines[i].includes('|'); i++) {
        const row = cells(proseLine(lines[i]));
        // Progress trims trailing newlines. A final pipe can also finish a full row.
        if (
          live &&
          !live.complete &&
          i === lines.length - 1 &&
          (!lines[i].trimEnd().endsWith('|') || row.length !== head.length)
        )
          continue;
        rows.push(head.map((_, k) => `<td>${inline(row[k] ?? '')}</td>`).join(''));
      }
      if (live) {
        live.blocks.push({ header, rows });
        // Without a leading pipe, the first cell looks like prose until its separator arrives.
        if (!live.complete && i === lines.length - 1 && !line.trimStart().startsWith('|')) break;
      } else {
        out.push(
          `<div class="markdown-table" tabindex="0" role="region" aria-label="Table"><table><thead><tr>${header}</tr></thead><tbody>${rows.map((r) => `<tr>${r}</tr>`).join('')}</tbody></table></div>`
        );
      }
      i--;
      continue;
    }
    // Hold a possible header while its rule is still arriving.
    if (
      live &&
      !live.complete &&
      line.includes('|') &&
      (i === lines.length - 1 || (i === lines.length - 2 && /^[\s|:-]*$/.test(lines[i + 1])))
    )
      break;
    if (!line.trim()) {
      flushPara();
      closeItemPara();
      afterBlank = true;
      // A list carries on over blank lines when the next line is another item ("1." … "2."), or
      // is indented under an item: its paragraph or its code.
      const next = lines.slice(i + 1).find((l) => l.trim());
      if (!next || !(ITEM.test(next) || underItem(indentOf(next)))) closeLists();
      continue;
    }
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) {
      closeAll();
      // One or two #s are a section, more a smaller heading: answers stay one level below the page.
      out.push(h[1].length <= 2 ? `<h3>${inline(h[2])}</h3>` : `<h4>${inline(h[2])}</h4>`);
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      closeAll();
      out.push('<hr>');
      continue;
    }
    const quote = /^\s*>\s?(.*)$/.exec(line);
    if (quote) {
      closeAll();
      const body = [quote[1]];
      while (i + 1 < lines.length && /^\s*>/.test(lines[i + 1]))
        body.push(lines[++i].replace(/^\s*>\s?/, ''));
      out.push(`<blockquote>${body.map(inline).join('<br>')}</blockquote>`);
      continue;
    }
    const item = ITEM.exec(line);
    if (item) {
      flushPara();
      closeItemPara();
      const indent = indentOf(line);
      const kind = /\d/.test(item[2]) ? 'ol' : 'ul';
      // Close lists deeper than this item; a sibling closes its open item.
      while (lists.length && indent < lists[lists.length - 1].indent) closeLists(lists.length - 1);
      const top = lists[lists.length - 1];
      // A numbered list that does not start at 1 keeps its number.
      const n = Number.parseInt(item[2], 10);
      const open = kind === 'ol' && n > 1 ? `<ol start="${n}"><li>` : `<${kind}><li>`;
      if (!top || indent > top.indent) {
        out.push(open);
        lists.push({ kind, indent });
      } else if (top.kind !== kind) {
        closeLists(lists.length - 1);
        out.push(open);
        lists.push({ kind, indent });
      } else out.push('</li><li>');
      out.push(inline(item[3]));
      continue;
    }
    // A line indented under a list item belongs to it: after a blank line it opens a paragraph of
    // the item, otherwise it carries on the line above.
    if (underItem(indentOf(line))) {
      toItemAt(indentOf(line));
      if (wasBlank) {
        out.push(`<p>${inline(line.trim())}`);
        itemPara = true;
      } else out.push(`<br>${inline(line.trim())}`);
      continue;
    }
    closeLists();
    para.push(line);
  }
  closeAll();
  return out.join('');
}

/** The same text with its marks taken out, for speaking it aloud or keeping it on the list. */
export function plainText(md: string): string {
  return previewFallback(md, false)
    .replace(/\r/g, '')
    .replace(/^[ \t]*(```|~~~).*$/gm, '')
    .replace(/^[ \t]*\|?[ \t]*:?-{2,}:?[ \t]*(\|[ \t]*:?-{2,}:?[ \t]*)*\|?[ \t]*$/gm, '')
    .replace(/^[ \t]*([*_])([ \t]*\1){2,}[ \t]*$/gm, '')
    .replace(/\|/g, ' ')
    .replace(/^[ \t]*#{1,6}\s+/gm, '')
    .replace(/^[ \t]*>\s?/gm, '')
    .replace(/^[ \t]*([-*+]|\d+[.)])\s+/gm, '')
    .replace(/!?\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/(\*\*|__|`)/g, '')
    .replace(/(^|[\s(])[*_](?=\S)([^*_\n]*?\S)[*_](?![A-Za-z0-9])/gm, '$1$2')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

/** A file is a single source block unless it is Markdown. Never interpret its HTML or fetch assets. */
export function renderFilePreview(path: string, text: string): string {
  const ext = /\.([a-z0-9+#-]+)$/i.exec(path)?.[1].toLowerCase() ?? '';
  // Bound parsing work even for minified files that fit in a single line.
  if (text.length <= 200_000) {
    if (['md', 'markdown', 'mdown', 'mkd', 'mdx'].includes(ext)) return renderMarkdown(text);
    if (ext && hljs.getLanguage(ext)) return codeBlock(text, ext);
  }
  return '<div class="whitespace-pre-wrap">' + esc(text) + '</div>';
}
