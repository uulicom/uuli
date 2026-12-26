import { isSandboxed } from '@uuli/platform';
import { FILE_LIMIT, FRAME_LIMIT, SignInRequired, type IO } from '@uuli/remote-protocol';
import WebSocket from 'ws';

function checkDestination(url: string, websocket: boolean) {
  const u = new URL(url);
  const local = u.hostname === '127.0.0.1' && u.protocol === (websocket ? 'ws:' : 'http:');
  const staging =
    import.meta.env?.DEV &&
    (u.hostname === 'relay-staging.uuli.com' ||
      (!websocket && u.hostname === 'auth-staging.uuli.com'));
  const remote =
    !isSandboxed() &&
    u.protocol === (websocket ? 'wss:' : 'https:') &&
    !u.port &&
    (staging || u.hostname === 'relay.uuli.com' || (!websocket && u.hostname === 'auth.uuli.com'));
  if ((!local && !remote) || u.username || u.password || !u.pathname.startsWith('/v1/'))
    throw Error('Invalid phone service address');
}
export const desktopIO: IO = {
  async request(url, { method, token, body }) {
    const sandboxPush =
      import.meta.env?.DEV &&
      !isSandboxed() &&
      method === 'POST' &&
      url === 'https://uuli-push-dev.uuli.workers.dev/v1/status';
    if (!sandboxPush) checkDestination(url, false);
    const response = await fetch(url, {
      method,
      redirect: 'error',
      credentials: 'omit',
      headers: {
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
        ...(body
          ? { 'Content-Type': method === 'PUT' ? 'application/octet-stream' : 'application/json' }
          : {})
      },
      body: body ? Uint8Array.from(body) : undefined,
      signal: AbortSignal.timeout(30000)
    });
    if (sandboxPush && response.status === 204) return new Uint8Array();
    if (sandboxPush || !response.ok || !response.body) {
      await response.body?.cancel();
      if (response.status === 401) throw new SignInRequired();
      throw Error('Phone service unavailable ' + response.status);
    }
    const limit = url.includes('/v1/blobs/') ? FILE_LIMIT + 16 : FRAME_LIMIT * 11;
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if ((size += value.length) > limit) {
        await reader.cancel();
        throw Error('Response too large');
      }
      chunks.push(value);
    }
    return Buffer.concat(chunks);
  },
  async connect(url, { token }, handlers) {
    checkDestination(url, true);
    if (!token) throw Error('Sign in to connect');
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url, {
        headers: { Authorization: 'Bearer ' + token, 'X-Uuli-Lease': '1' },
        perMessageDeflate: false,
        maxPayload: FRAME_LIMIT,
        followRedirects: false,
        handshakeTimeout: 10000
      });
      ws.on('error', () => {
        reject(Error('Phone service unavailable'));
        ws.terminate();
      });
      ws.on('close', () => {
        reject(Error('Phone connection closed'));
        handlers.closed();
      });
      ws.on('message', (data, binary) => {
        if (binary) ws.terminate();
        else handlers.message(data.toString());
      });
      ws.once('open', () =>
        resolve({
          send(data) {
            if (ws.readyState !== WebSocket.OPEN || ws.bufferedAmount > FRAME_LIMIT * 8)
              throw Error('Phone unavailable');
            ws.send(data);
          },
          close() {
            ws.terminate();
          }
        })
      );
    });
  }
};
