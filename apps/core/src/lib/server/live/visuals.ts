// An image reference names output from this call. It never names a file, URL or login.
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  realpathSync
} from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { PNG } from 'pngjs';

export type Picture = { bytes: Buffer; width: number; height: number };
export type Visuals = { imageHome?: string; drawings?: string[] };

const MAX_BYTES = 12 * 1024 * 1024;
const MAX_PIXELS = 6_000_000;
const MAX_TOTAL = 32 * 1024 * 1024;
const MAX_IMAGES = 16;
const sizeOK = (w: number, h: number) =>
  w > 0 && h > 0 && w <= 4096 && h <= 4096 && w * h <= MAX_PIXELS;

// Codex puts each run's images in a thread subfolder, including when exec is ephemeral.
function generated(home: string) {
  const root = join(realpathSync(home), '.codex', 'generated_images');
  if (realpathSync(root) !== root) throw Error();
  const files: { path: string; at: number }[] = [];
  for (const group of readdirSync(root, { withFileTypes: true })) {
    if (!group.isDirectory()) continue;
    const dir = join(root, group.name);
    if (realpathSync(dir) !== dir) throw Error();
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.png')) continue;
      const path = join(dir, entry.name);
      files.push({ path, at: lstatSync(path).birthtimeMs });
      if (files.length > MAX_IMAGES) throw Error();
    }
  }
  return files.sort((a, b) => a.at - b.at || a.path.localeCompare(b.path));
}

function readPng(path: string): Picture {
  if (realpathSync(path) !== path) throw Error();
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const file = fstatSync(fd);
    if (
      !file.isFile() ||
      file.nlink !== 1 ||
      file.size < 33 ||
      file.size > MAX_BYTES ||
      realpathSync(path) !== path ||
      lstatSync(path).ino !== file.ino
    )
      throw Error();
    const bytes = Buffer.alloc(file.size);
    if (readSync(fd, bytes) !== bytes.length) throw Error();
    return decodePng(bytes);
  } finally {
    closeSync(fd);
  }
}

export function decodePng(bytes: Buffer): Picture {
  if (
    bytes.length < 33 ||
    bytes.length > MAX_BYTES ||
    bytes.toString('ascii', 12, 16) !== 'IHDR' ||
    bytes.readUInt32BE(8) !== 13 ||
    !sizeOK(bytes.readUInt32BE(16), bytes.readUInt32BE(20)) ||
    bytes[24] !== 8 ||
    bytes[28] !== 0
  )
    throw Error();
  // Decode before use. Leave provider metadata and any trailing bytes out of the file.
  const image = PNG.sync.read(bytes, { checkCRC: true });
  return {
    bytes: PNG.sync.write(image, { deflateLevel: 3 }),
    width: image.width,
    height: image.height
  };
}

let renderer: Promise<typeof import('@resvg/resvg-wasm')> | undefined;
async function startRenderer() {
  const lib = await import('@resvg/resvg-wasm');
  const wasm = createRequire(import.meta.url).resolve('@resvg/resvg-wasm/index_bg.wasm');
  await lib.initWasm(new Uint8Array(readFileSync(wasm)));
  return lib;
}

// A model can draw shapes and paths even when it has no native image tool.
// Use a local renderer with no fonts, external resources, scripting, or active SVG output.
export async function drawSvg(svg: string): Promise<Picture> {
  if (
    !svg ||
    svg.length > 32000 ||
    !/^\s*<svg\s/.test(svg) ||
    /<!|<\?|&|(?:href|style|on\w+)\s*=|@|url\s*\(\s*[^#]/i.test(svg)
  )
    throw Error();
  const tags = [...svg.matchAll(/<\/?([^\s/>]+)/g)];
  if (
    tags.length > 500 ||
    tags.some(
      (t) =>
        !/^(svg|g|path|rect|circle|ellipse|line|polyline|polygon|defs|linearGradient|radialGradient|stop|title|desc)$/.test(
          t[1]
        )
    )
  )
    throw Error();
  const { Resvg } = await (renderer ??= startRenderer());
  const art = new Resvg(svg, { font: { loadSystemFonts: false } });
  try {
    if (!sizeOK(art.width, art.height)) throw Error();
    const image = art.render();
    try {
      if (!image.pixels.some((value, i) => i % 4 === 3 && value > 0)) throw Error();
      return { bytes: Buffer.from(image.asPng()), width: image.width, height: image.height };
    } finally {
      image.free();
    }
  } finally {
    art.free();
  }
}

export const pictureLine = /^!\[([^\]\n]*)\]\(((?:generated|drawing):[1-9]\d?)\)$/;

// Resolve all references before offering any change. A missing picture must fail the request.
export async function picturesFor(
  markdown: string,
  visuals: Visuals
): Promise<Map<string, Picture> | string> {
  const pictures = new Map<string, Picture>();
  let files: ReturnType<typeof generated> | undefined;
  let total = 0;
  let count = 0;
  let fenced = false;
  for (const line of markdown.split(/\r?\n/)) {
    if (/^\s*(?:```|~~~)/.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (fenced || !/!\[[^\]]*\]\(/.test(line)) continue;
    const match = pictureLine.exec(line.trim());
    if (!match)
      return 'Put each picture on a line of its own as ![description](generated:1) or ![description](drawing:1). Uuli does not fetch image links.';
    const id = match[2];
    const n = Number(id.split(':')[1]) - 1;
    if (++count > MAX_IMAGES) return 'Use at most 16 images in a file.';
    try {
      if (!pictures.has(id)) {
        if (id.startsWith('drawing:')) {
          pictures.set(id, await drawSvg(visuals.drawings?.[n] ?? ''));
        } else {
          if (!visuals.imageHome) throw Error();
          files ??= generated(visuals.imageHome);
          pictures.set(id, readPng(files[n].path));
        }
      }
      total += pictures.get(id)!.bytes.length;
      if (total > MAX_TOTAL) return 'Use smaller images. The images together exceed 32 MB.';
    } catch {
      return id.startsWith('drawing:')
        ? 'Could not render ' +
            id +
            '. Supply a self-contained SVG of visible shapes and paths with explicit dimensions and no text or links.'
        : 'Uuli could not find a usable ' +
            id +
            ' in this turn. Generate images one at a time in this request or supply an original SVG drawing. Nothing was saved.';
    }
  }
  return pictures;
}
