import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { PNG } from 'pngjs';
import type { Box, Strokes } from '#lib/screen/geometry.ts';
import type { ScreenLine } from './look.ts';

// Tesseract emits a level-four bounding box followed by the words on that line.
// A malformed box must never turn into unmasked text.
export function screenLines(tsv: string, width: number, height: number): ScreenLine[] {
  const lines: ScreenLine[] = [];
  let line: ScreenLine | undefined;
  for (const row of tsv.trimEnd().split('\n')) {
    if (!row) continue;
    const fields = row.split('\t');
    const level = Number(fields[0]);
    if (![1, 2, 3, 4, 5].includes(level) || fields.length < 11) throw Error();
    if (level < 4) {
      line = undefined;
      continue;
    }
    const [x, y, w, h] = fields.slice(6, 10).map(Number);
    if (
      ![x, y, w, h].every(Number.isSafeInteger) ||
      x < 0 ||
      y < 0 ||
      w <= 0 ||
      h <= 0 ||
      x + w > width ||
      y + h > height
    )
      throw Error();
    if (level === 4) {
      line = { text: '', box: { x, y, width: w, height: h } };
      lines.push(line);
    } else {
      if (!line) throw Error();
      const b = line.box;
      // Tesseract can extend a word beyond its reported line. Both boxes
      // passed image bounds checks above. Mask their union, never clip a word.
      const left = Math.min(b.x, x);
      const top = Math.min(b.y, y);
      line.box = {
        x: left,
        y: top,
        width: Math.max(b.x + b.width, x + w) - left,
        height: Math.max(b.y + b.height, y + h) - top
      };
      line.text = [line.text, fields.slice(11).join(' ')].join(' ').trim();
    }
  }
  if (lines.some((l) => !l.text)) throw Error();
  return lines;
}

let busy = false;
export async function readWindow(bytes: Buffer, width: number, height: number) {
  if (busy) throw Error();
  const file = join(
    dirname(createRequire(import.meta.url).resolve('@uuli/funnel')),
    'scanners',
    'scan-worker.mjs'
  );
  const worker = new Worker(file, {
    workerData: { bytes, dir: '', maxPages: 1, windowPng: true },
    resourceLimits: { maxOldGenerationSizeMb: 256 }
  });
  busy = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const text = await new Promise<string>((resolve, reject) => {
      timer = setTimeout(() => reject(Error()), 20000);
      worker.once('error', reject);
      worker.once('exit', () => reject(Error()));
      worker.on('message', (m) => {
        if (m.failed) reject(Error());
        if (typeof m.tsv === 'string') resolve(m.tsv);
      });
    });
    return screenLines(text, width, height);
  } finally {
    clearTimeout(timer);
    busy = false;
    await worker.terminate();
  }
}

// The HUD supplies tightly packed, bounded RGBA pixels. Encode locally without
// metadata. Paint the user's ink first and opaque redactions last.
export function windowPng(
  data: Buffer,
  width: number,
  height: number,
  strokes: Strokes = [],
  cover: Box[] = []
) {
  if (
    ![width, height].every((n) => Number.isSafeInteger(n) && n > 0 && n <= 1568) ||
    data.length !== width * height * 4
  )
    throw Error();
  const image = new PNG({ width, height });
  data.copy(image.data);
  for (let i = 3; i < data.length; i += 4) image.data[i] = 255;
  let budget = 120000;
  for (const path of strokes) {
    for (const radius of [3, 1.75]) {
      for (let i = 0; i < path.length; i++) {
        const [x, y] = path[i],
          [a, b] = path[i - 1] ?? path[i];
        const steps = Math.max(1, Math.ceil(Math.hypot(x - a, y - b)));
        budget -= steps;
        if (budget < 0) throw Error();
        for (let j = 0; j <= steps; j++) {
          const cx = Math.round(a + ((x - a) * j) / steps),
            cy = Math.round(b + ((y - b) * j) / steps);
          for (let u = -3; u <= 3; u++)
            for (let v = -3; v <= 3; v++) {
              if (
                u * u + v * v > radius * radius ||
                cx + u < 0 ||
                cy + v < 0 ||
                cx + u >= width ||
                cy + v >= height
              )
                continue;
              image.data.writeUInt32BE(
                radius === 3 ? 0xffffffff : 0xff175cff,
                4 * ((cy + v) * width + cx + u)
              );
            }
        }
      }
    }
  }
  for (const b of cover) {
    const x = Math.max(0, b.x - 4),
      right = Math.min(width, b.x + b.width + 4);
    for (let y = Math.max(0, b.y - 4); y < Math.min(height, b.y + b.height + 4); y++)
      image.data.fill(Buffer.from([0, 0, 0, 255]), 4 * (y * width + x), 4 * (y * width + right));
  }
  return PNG.sync.write(image);
}
