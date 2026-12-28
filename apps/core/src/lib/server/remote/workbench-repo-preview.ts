import { decode } from 'jpeg-js';
import { PNG } from 'pngjs';
import { decodePng, drawSvg } from '../live/visuals.ts';

// Two previews must fit alongside the review in a single encrypted reply.
// Rebuild the pixels so metadata, embedded links and scripts never travel.
export async function repoPreview(bytes: Buffer | null) {
  if (!bytes?.length || bytes.length > 6 * 1024 * 1024) return;
  try {
    const source =
      bytes[0] === 255 && bytes[1] === 216
        ? decode(bytes, {
            maxResolutionInMP: 6,
            maxMemoryUsageInMB: 128,
            tolerantDecoding: false
          })
        : PNG.sync.read(
            bytes[0] === 137
              ? decodePng(bytes).bytes
              : (await drawSvg(bytes.toString('utf8'))).bytes
          );
    const { width, height, data } = source;
    if (!width || !height || width > 4096 || height > 4096) return;
    for (const size of [640, 320, 160, 80, 48]) {
      const scale = Math.min(1, size / Math.max(width, height));
      const target = new PNG({
        width: Math.max(1, Math.round(width * scale)),
        height: Math.max(1, Math.round(height * scale))
      });
      for (let y = 0; y < target.height; y++) {
        const row = Math.floor((y * height) / target.height) * width;
        for (let x = 0; x < target.width; x++) {
          const offset = (row + Math.floor((x * width) / target.width)) * 4;
          target.data.writeUInt32LE(data.readUInt32LE(offset), (y * target.width + x) * 4);
        }
      }
      const png = PNG.sync.write(target, { deflateLevel: 3 });
      if (png.length <= 14 * 1024) return 'data:image/png;base64,' + png.toString('base64');
    }
  } catch {
    // Leave unsupported, malformed or active artwork as text or a binary notice.
  }
}
