import { SaxesParser } from 'saxes';
export const svgError =
  'Invalid SVG. Use one complete SVG root with the SVG namespace and no extra text outside it.';
export function validSvg(data: Uint8Array | string) {
  try {
    const xml =
      typeof data === 'string' ? data : new TextDecoder('utf-8', { fatal: true }).decode(data);
    const parser = new SaxesParser({ xmlns: true });
    let root = false;
    parser.on('doctype', () => {
      throw Error();
    });
    parser.on('opentag', (tag) => {
      if (root) return;
      if (tag.local !== 'svg' || tag.uri !== 'http://www.w3.org/2000/svg') throw Error();
      root = true;
    });
    parser.write(xml).close();
    return root;
  } catch {
    return false;
  }
}
