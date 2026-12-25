// Portable output for Windows and Linux. Walk the same parsed Markdown as PDF/HTML.
// Every user string becomes literal text. No fields, relationships to
// external parts, executable content or imports of a user's office profile.
import { strToU8, zipSync } from 'fflate';
import type { Block, Run } from './document.ts';

type Line = { runs: Run[]; level?: number; indent?: number; rule?: true };
type Writer = {
  line: (line: Line) => string;
  page: string;
  table: (rows: Run[][][]) => string;
};
const size = (level = 0) => [11, 20, 16, 14, 13, 12, 11][level];
function body(blocks: Block[], out: Writer) {
  return blocks
    .map((b) => {
      switch (b.type) {
        case 'heading':
        case 'paragraph':
          return out.line(b);
        case 'quote':
          return out.line({ indent: 1, runs: b.runs.map((r) => ({ ...r, italic: true })) });
        case 'list':
          return b.items
            .map(({ runs, depth }, i) =>
              out.line({
                indent: depth + 1,
                runs: [{ text: b.ordered ? `${i + 1}. ` : '• ' }, ...runs]
              })
            )
            .join('');
        case 'code':
          return b.text
            .split('\n')
            .map((text) => out.line({ runs: [{ text, code: true }] }))
            .join('');
        case 'page':
          return out.page;
        case 'rule':
          return out.line({ runs: [], rule: true });
        case 'table':
          return out.table([
            b.head.map((c) => c.map((r) => ({ ...r, bold: true as const }))),
            ...b.rows
          ]);
        case 'picture':
          throw Error('Pictures need PDF or HTML');
      }
    })
    .join('');
}

const xml = (s: string) =>
  s
    .toWellFormed()
    .replace(/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
const part = (content: string) => strToU8('<?xml version="1.0" encoding="UTF-8"?>' + content);

function docx(blocks: Block[]) {
  const run = (r: Run, level?: number) => {
    const font = r.code ? '<w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/>' : '';
    const style = font + (r.bold || level ? '<w:b/>' : '') + (r.italic ? '<w:i/>' : '');
    const text = xml(r.text)
      .replace(/\r?\n/g, '</w:t><w:br/><w:t xml:space="preserve">')
      .replaceAll('\t', '</w:t><w:tab/><w:t xml:space="preserve">');
    return `<w:r><w:rPr>${style}<w:sz w:val="${r.code ? 20 : size(level) * 2}"/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
  };
  const line = ({ runs, level, indent = 0, rule }: Line) => {
    const border = rule
      ? '<w:pBdr><w:bottom w:val="single" w:sz="6" w:color="888888"/></w:pBdr>'
      : '';
    const outline = level ? `<w:outlineLvl w:val="${level - 1}"/>` : '';
    return `<w:p><w:pPr>${level ? '<w:keepNext/>' : ''}${border}<w:spacing w:before="${level ? 140 : 0}" w:after="100"/><w:ind w:left="${indent * 360}"/>${outline}</w:pPr>${runs.map((r) => run(r, level)).join('')}</w:p>`;
  };
  const content = body(blocks, {
    line,
    page: '<w:p><w:r><w:br w:type="page"/></w:r></w:p>',
    table(rows) {
      const width = Math.floor(9000 / rows[0].length);
      const borders = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV']
        .map((side) => `<w:${side} w:val="single" w:sz="4" w:color="CCCCCC"/>`)
        .join('');
      const grid = `<w:gridCol w:w="${width}"/>`.repeat(rows[0].length);
      const lines = rows
        .map(
          (row) =>
            '<w:tr>' +
            row
              .map(
                (runs) =>
                  `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/></w:tcPr>${line({ runs })}</w:tc>`
              )
              .join('') +
            '</w:tr>'
        )
        .join('');
      return `<w:tbl><w:tblPr><w:tblBorders>${borders}</w:tblBorders></w:tblPr><w:tblGrid>${grid}</w:tblGrid>${lines}</w:tbl>`;
    }
  });
  return Buffer.from(
    zipSync({
      '[Content_Types].xml': part(
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
      ),
      '_rels/.rels': part(
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'
      ),
      'word/document.xml': part(
        `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${content}<w:sectPr/></w:body></w:document>`
      )
    })
  );
}

function odt(blocks: Block[]) {
  const type = 'application/vnd.oasis.opendocument.text';
  const ns = 'urn:oasis:names:tc:opendocument:xmlns:';
  const styles = new Map<string, { id: string; family: string }>();
  function style(family: string, props: string) {
    const id = styles.get(props)?.id ?? 'S' + styles.size;
    if (!styles.has(props)) styles.set(props, { id, family });
    return `${family === 'table-cell' ? 'table' : 'text'}:style-name="${id}"`;
  }
  const run = (r: Run, level?: number) => {
    const props = [
      `fo:font-size="${r.code ? 10 : size(level)}pt"`,
      r.bold || level ? 'fo:font-weight="bold"' : '',
      r.italic ? 'fo:font-style="italic"' : '',
      r.code ? 'fo:font-family="monospace"' : ''
    ].join(' ');
    const attr = style('text', `<style:text-properties ${props}/>`);
    const text = xml(r.text)
      .replace(/ +/g, (s) => `<text:s text:c="${s.length}"/>`)
      .replaceAll('\t', '<text:tab/>')
      .replace(/\r?\n/g, '<text:line-break/>');
    return `<text:span ${attr}>${text}</text:span>`;
  };
  const line = ({ runs, level, indent = 0, rule }: Line) => {
    const border = rule ? 'fo:border-bottom="0.75pt solid #888888"' : '';
    const attr = style(
      'paragraph',
      `<style:paragraph-properties fo:margin-left="${indent * 0.25}in" fo:margin-bottom="5pt" ${border}/>`
    );
    const tag = level ? 'text:h' : 'text:p';
    const heading = level ? `text:outline-level="${level}"` : '';
    return `<${tag} ${heading} ${attr}>${runs.map((r) => run(r, level)).join('')}</${tag}>`;
  };
  const page = style('paragraph', '<style:paragraph-properties fo:break-after="page"/>');
  const cell = style(
    'table-cell',
    '<style:table-cell-properties fo:border="0.5pt solid #cccccc" fo:padding="3pt"/>'
  );
  let serial = 0;
  const content = body(blocks, {
    line,
    page: `<text:p ${page}/>`,
    table(rows) {
      const lines = rows
        .map(
          (row) =>
            '<table:table-row>' +
            row
              .map(
                (runs) =>
                  `<table:table-cell ${cell} office:value-type="string">${line({ runs })}</table:table-cell>`
              )
              .join('') +
            '</table:table-row>'
        )
        .join('');
      return `<table:table table:name="Table${++serial}"><table:table-column table:number-columns-repeated="${rows[0].length}"/>${lines}</table:table>`;
    }
  });
  const automatic = [...styles]
    .map(([props, { id, family }]) => {
      return `<style:style style:name="${id}" style:family="${family}">${props}</style:style>`;
    })
    .join('');
  return Buffer.from(
    zipSync({
      mimetype: [strToU8(type), { level: 0 }],
      'META-INF/manifest.xml': part(
        `<manifest:manifest xmlns:manifest="${ns}manifest:1.0" manifest:version="1.3"><manifest:file-entry manifest:full-path="/" manifest:version="1.3" manifest:media-type="${type}"/><manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/></manifest:manifest>`
      ),
      'content.xml': part(
        `<office:document-content office:version="1.3" xmlns:office="${ns}office:1.0" xmlns:style="${ns}style:1.0" xmlns:text="${ns}text:1.0" xmlns:table="${ns}table:1.0" xmlns:fo="${ns}xsl-fo-compatible:1.0"><office:automatic-styles>${automatic}</office:automatic-styles><office:body><office:text>${content}</office:text></office:body></office:document-content>`
      )
    })
  );
}

function rtf(blocks: Block[]) {
  // RTF encodes non-ASCII text as signed UTF-16 code units, including pairs.
  const escape = (s: string) =>
    s.toWellFormed().replace(/[{}\\]|[^\x20-\x7e]/g, (c) => {
      if ('{}\\'.includes(c)) return '\\' + c;
      if (c === '\t') return '\\tab ';
      if (c === '\n') return '\\line ';
      const n = c.charCodeAt(0);
      return n < 32 ? '' : `\\u${n > 32767 ? n - 65536 : n}?`;
    });
  const line = ({ runs, level, indent = 0, rule }: Line, inTable = false) => {
    const style = rule ? '\\brdrb\\brdrs\\brdrw10' : '';
    const text = runs
      .map(
        (r) =>
          `{\\f${r.code ? 1 : 0}\\fs${r.code ? 20 : size(level) * 2}${r.bold || level ? '\\b' : ''}${r.italic ? '\\i' : ''} ${escape(r.text)}}`
      )
      .join('');
    return `\\pard${inTable ? '\\intbl' : ''}\\sa100\\li${indent * 360}${style} ${text}${inTable ? '\\cell ' : '\\par\n'}`;
  };
  const content = body(blocks, {
    line,
    page: '\\page ',
    table(rows) {
      const grid = rows[0]
        .map((_, i) => '\\cellx' + Math.floor((9000 * (i + 1)) / rows[0].length))
        .join('');
      return (
        rows
          .map(
            (row) =>
              '\\trowd\\trgaph60' +
              grid +
              row.map((runs) => line({ runs }, true)).join('') +
              '\\row\n'
          )
          .join('') + '\\pard '
      );
    }
  });
  return Buffer.from(
    `{\\rtf1\\ansi\\deff0\\uc1{\\fonttbl{\\f0\\fswiss Arial;}{\\f1\\fmodern Courier New;}}\\margl1080\\margr1080\n${content}}`,
    'ascii'
  );
}

export function officeDocument(format: 'docx' | 'odt' | 'rtf', blocks: Block[]) {
  return { docx, odt, rtf }[format](blocks);
}
