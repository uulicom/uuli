import { request } from 'node:https';
import { Readable } from 'node:stream';
import { localName, pinnedLookup } from './page.ts';

export const checkedFetch: typeof fetch = async (input, init) => {
  const source = new Request(input, init);
  const url = new URL(source.url);
  if (url.protocol !== 'https:' || localName(url.hostname)) throw Error();
  const body = source.body ? Buffer.from(await source.arrayBuffer()) : undefined;
  // Check DNS at socket creation. Never forward credentials through redirects.
  return new Promise<Response>((resolve, reject) => {
    const req = request(
      url,
      {
        method: source.method,
        headers: Object.fromEntries(source.headers),
        lookup: pinnedLookup(),
        signal: source.signal
      },
      (res) => {
        const status = res.statusCode ?? 500;
        if (status >= 300 && status < 400) {
          res.destroy();
          reject(Error('Redirect refused'));
          return;
        }
        const headers = new Headers();
        for (const [name, value] of Object.entries(res.headers))
          if (value) headers.set(name, Array.isArray(value) ? value.join(', ') : value);
        const empty =
          status === 204 || status === 205 || status === 304 || source.method === 'HEAD';
        if (empty) res.resume();
        const response = new Response(
          empty ? null : (Readable.toWeb(res) as ReadableStream<Uint8Array>),
          { status, headers }
        );
        Object.defineProperty(response, 'url', { value: url.href });
        resolve(response);
      }
    );
    req.setTimeout(60000, () => req.destroy(Error('Timeout')));
    req.on('error', reject);
    req.end(body);
  });
};
