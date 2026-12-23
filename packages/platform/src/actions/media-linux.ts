// Keep binary decoders out of the webview. A private temporary directory
// belongs to the caller. Only raster bytes come back from the subprocess.
import { existsSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { available } from '../capabilities.ts';
import { os } from '../os.ts';
import { run } from '../exec.ts';

/** A packaged system font for extended Latin, Greek and Cyrillic in a PDF.
 * Never open a path from the model, the checkout or a per-user font config.
 * See https://pdfkit.org/docs/text.html#fonts */
export function linuxDocumentFont() {
  if (os !== 'linux') return;
  return [
    '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
    '/usr/share/fonts/dejavu-sans-fonts/DejaVuSans.ttf',
    '/usr/share/fonts/google-noto-vf/NotoSans[wght].ttf',
    '/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf',
    '/usr/share/fonts/liberation-sans/LiberationSans-Regular.ttf',
    '/usr/share/fonts/truetype/liberation2/LiberationSans-Regular.ttf'
  ].find(existsSync);
}

const options = (dir: string) => ({
  cwd: dir,
  env: { HOME: dir, TMPDIR: dir, PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' },
  maxBuffer: 16_384,
  timeoutMs: 30_000
});

// The caller already made a single-page PDF. Ubuntu provides the Poppler
// command. Fedora Workstation provides the same renderer through GI.
const pdf = String.raw`
import cairo, gi, math, pathlib, sys
gi.require_version("Poppler", "0.18")
gi.require_foreign("cairo")
from gi.repository import Poppler
doc = Poppler.Document.new_from_file(pathlib.Path(sys.argv[1]).as_uri(), None)
if doc.get_n_pages() != 1: sys.exit(1)
page = doc.get_page(0)
w, h = page.get_size()
if not (0 < w <= 10000 and 0 < h <= 10000): sys.exit(1)
scale = 1600 / max(w, h)
surface = cairo.ImageSurface(cairo.FORMAT_RGB24, math.ceil(w*scale), math.ceil(h*scale))
ctx = cairo.Context(surface)
ctx.set_source_rgb(1, 1, 1)
ctx.paint()
ctx.scale(scale, scale)
page.render(ctx)
surface.write_to_png("preview.png")
`;

export async function linuxPdfPreview(page: string): Promise<Buffer | null> {
  if (os !== 'linux' || !available('image-convert')) return null;
  const dir = dirname(page);
  const tool = '/usr/bin/pdftocairo';
  const result = existsSync(tool)
    ? await run(tool, ['-png', '-singlefile', '-scale-to', '1600', page, 'preview'], options(dir))
    : await run('/usr/bin/python3', ['-I', '-c', pdf, page], options(dir));
  if (!result.ok) return null;
  const bytes = await readFile(join(dir, 'preview.png'));
  return bytes.length > 24 &&
    bytes.toString('hex', 0, 8) === '89504e470d0a1a0a' &&
    bytes.readUInt32BE(16) <= 1601 &&
    bytes.readUInt32BE(20) <= 1601
    ? bytes
    : null;
}

// Accept local raster formats only. Bound the decoded size as well as the
// file size, honor camera orientation, and crop before changing dimensions.
const image = String.raw`
import gi, json, resource, sys
gi.require_version("GdkPixbuf", "2.0")
from gi.repository import GdkPixbuf as G
resource.setrlimit(resource.RLIMIT_FSIZE, (104857600,104857600))
src, target, fmt, request = sys.argv[1:]
def check(w,h):
    if not (0 < w <= 20000 and 0 < h <= 20000 and w*h <= 50000000): sys.exit(1)
kind, w, h = G.Pixbuf.get_file_info(src)
if not kind or kind.get_name() not in ("jpeg","png","tiff","bmp","webp","avif","gif","heif"): sys.exit(1)
check(w,h)
pic = G.Pixbuf.new_from_file(src).apply_embedded_orientation()
w,h = pic.get_width(), pic.get_height()
check(w,h)
q = json.loads(request)
if q.get("cropWidth"):
    cw,ch = q["cropWidth"],q["cropHeight"]
    if cw>w or ch>h: sys.exit(1)
    pic = pic.new_subpixbuf((w-cw)//2,(h-ch)//2,cw,ch)
    w,h = cw,ch
tw,th = q.get("width"),q.get("height")
if tw or th:
    tw = tw or max(1,round(th*w/h))
    th = th or max(1,round(tw*h/w))
else: tw,th = w,h
limit = q.get("max")
if limit and max(tw,th)>limit:
    factor = limit/max(tw,th)
    tw,th = max(1,round(tw*factor)),max(1,round(th*factor))
check(tw,th)
if (tw,th)!=(w,h): pic = pic.scale_simple(tw,th,G.InterpType.BILINEAR)
if fmt=="jpeg" and pic.get_has_alpha():
    opaque = G.Pixbuf.new(G.Colorspace.RGB,False,8,tw,th)
    opaque.fill(0xffffffff)
    pic.composite(opaque,0,0,tw,th,0,0,1,1,G.InterpType.NEAREST,255)
    pic = opaque
if not pic.savev(target,fmt,[],[]): sys.exit(1)
print(tw,th)
`;

export async function linuxImage(
  source: string,
  output: string,
  format: string,
  request: {
    max?: number;
    width?: number;
    height?: number;
    cropWidth?: number;
    cropHeight?: number;
  }
) {
  if (
    os !== 'linux' ||
    !available('image-convert') ||
    !['jpeg', 'png', 'tiff', 'bmp'].includes(format)
  )
    return null;
  const result = await run(
    '/usr/bin/python3',
    ['-I', '-c', image, source, output, format, JSON.stringify(request)],
    options(dirname(output))
  );
  const size = /^(\d+) (\d+)$/.exec(result.stdout.trim());
  if (!result.ok || !size) return null;
  const file = await stat(output);
  if (!file.isFile() || file.size === 0 || file.size > 100 * 1024 * 1024) return null;
  return { bytes: await readFile(output), detail: size[1] + ' × ' + size[2] };
}
