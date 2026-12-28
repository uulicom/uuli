import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { open, realpath, lstat } from 'node:fs/promises';
import { createServer, request } from 'node:http';
import { extname, join } from 'node:path';

const mime = new Map(
  Object.entries({
    '.html': 'text/html',
    '.htm': 'text/html',
    '.css': 'text/css',
    '.js': 'text/javascript',
    '.mjs': 'text/javascript',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2'
  })
);

// Only snapshot visible web assets from this result. Never resolve an HTTP
// request against disk or mount the repository as a document root.
export async function staticPreview(
  folder: string,
  paths: string[],
  valid: () => Promise<boolean>
) {
  paths = paths.map((path) => path.replaceAll('\\', '/'));
  const pages = paths.filter((p) => /\.html?$/i.test(p));
  const entry = pages.includes('index.html')
    ? 'index.html'
    : pages.length === 1
      ? pages[0]
      : undefined;
  if (
    !entry ||
    paths.length > 512 ||
    paths.some((p) => /\.(?:tsx?|jsx|vue|svelte|astro)$/i.test(p))
  )
    return;
  const assets = new Map<string, { type: string; data: Buffer }>();
  let remaining = 16 * 1024 * 1024;
  for (const name of paths) {
    const type = mime.get(extname(name).toLowerCase());
    if (!type || !/^(?:[\w-][\w. -]*\/)*[\w-][\w. -]*$/.test(name)) continue;
    const file = join(folder, name);
    if ((await realpath(file)) !== file) return;
    const disk = await lstat(file);
    if (!disk.isFile() || disk.nlink !== 1) return;
    const handle = await open(
      file,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
    );
    try {
      const info = await handle.stat();
      if (
        !info.isFile() ||
        info.dev !== disk.dev ||
        info.ino !== disk.ino ||
        info.nlink !== 1 ||
        info.size > remaining ||
        (await realpath(file)) !== file
      )
        return;
      remaining -= info.size;
      const data = Buffer.alloc(info.size);
      if ((await handle.read(data)).bytesRead !== data.length) return;
      assets.set(name, { type, data });
    } finally {
      await handle.close();
    }
  }
  if (!assets.has(entry) || !(await valid())) return;
  const prefix = '/' + randomUUID() + '/';
  let host = '';
  const server = createServer((req, res) => {
    const path = req.url?.split('?')[0];
    let asset;
    if (
      req.headers.host === host &&
      (req.method === 'GET' || req.method === 'HEAD') &&
      path?.startsWith(prefix)
    ) {
      try {
        asset = assets.get(decodeURIComponent(path.slice(prefix.length)) || entry);
      } catch {
        /* malformed URL */
      }
    }
    if (!asset) {
      res.writeHead(404).end();
      return;
    }
    res
      .writeHead(200, {
        'Content-Type': asset.type,
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
        'X-Content-Type-Options': 'nosniff',
        'Cross-Origin-Resource-Policy': 'same-origin',
        'Content-Security-Policy':
          "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; img-src 'self' data:; worker-src 'none'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
      })
      .end(req.method === 'HEAD' ? undefined : asset.data);
  });
  const close = () => {
    server.close();
    server.closeAllConnections();
  };
  try {
    await new Promise<void>((resolve, reject) =>
      server.once('error', reject).listen(0, '127.0.0.1', resolve)
    );
    server.unref();
    const address = server.address();
    if (!address || typeof address === 'string') throw Error();
    host = '127.0.0.1:' + address.port;
    const url =
      'http://' +
      host +
      prefix +
      (entry === 'index.html' ? '' : entry.split('/').map(encodeURIComponent).join('/'));
    // This probe can only reach our bound socket. Never follow redirects.
    await new Promise<void>((resolve, reject) => {
      const probe = request(
        {
          host: '127.0.0.1',
          port: address.port,
          path: new URL(url).pathname,
          method: 'HEAD',
          agent: false,
          signal: AbortSignal.timeout(2000)
        },
        (response) => {
          response.destroy();
          if (response.statusCode === 200) resolve();
          else reject(new Error('Preview unavailable'));
        }
      );
      probe.on('error', reject);
      probe.end();
    });
    return { url, close };
  } catch (error) {
    close();
    throw error;
  }
}
