// The one way out of the box for a package download: a proxy of Uuli's own on 127.0.0.1, open
// for one run, that joins only the hosts the download needs (a registry, or the repo's own git
// remote) and refuses every other. The box itself reaches only localhost, so a program the
// download starts cannot go around it, and when the run ends the proxy closes, so nothing left
// running keeps the internet. docs/decisions/2026-12-10_the-box-opens-only-what-a-run-needs.md
import { createServer, type IncomingMessage } from 'node:http';
import { connect, type Socket } from 'node:net';

/** An open proxy: its port, the hosts it refused, and how to close it. */
export interface Door {
  port: number;
  /** Each host a run asked for that is not on its list, once. */
  refused: string[];
  close(): Promise<void>;
}

/** `host:port` as a CONNECT line asks for it, lower case, or null when it is not one. */
export function hostOf(target: string): string | null {
  const m = /^([a-z0-9.-]+):(\d{1,5})$/i.exec(target.trim());
  if (!m || Number(m[2]) < 1 || Number(m[2]) > 65535) return null;
  return `${m[1].toLowerCase()}:${Number(m[2])}`;
}

/**
 * Opens a proxy on 127.0.0.1 that tunnels (HTTP CONNECT) only to `hosts`, each `host:port`.
 * Plain HTTP requests are refused: every registry here speaks https.
 */
export function openDoor(hosts: string[]): Promise<Door> {
  const open = new Set(hosts.map((h) => hostOf(h)).filter((h): h is string => !!h));
  const refused = new Set<string>();
  const sockets = new Set<Socket>();
  const server = createServer((_req, res) => {
    res.writeHead(403, { 'content-type': 'text/plain' });
    res.end('Uuli’s box joins only https registries.\n');
  });
  server.on('connect', (req: IncomingMessage, client: Socket, head: Buffer) => {
    sockets.add(client);
    client.on('close', () => sockets.delete(client));
    client.on('error', () => client.destroy());
    const target = hostOf(req.url ?? '');
    if (!target || !open.has(target)) {
      refused.add(target ?? 'an address that is not a host');
      client.end('HTTP/1.1 403 Forbidden\r\n\r\n');
      return;
    }
    const [host, port] = target.split(':');
    const up = connect(Number(port), host, () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) up.write(head);
      up.pipe(client);
      client.pipe(up);
    });
    sockets.add(up);
    up.on('close', () => sockets.delete(up));
    up.on('error', () => {
      if (!client.destroyed) client.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
    });
  });
  return new Promise((done, fail) => {
    server.once('error', fail);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      done({
        port,
        get refused() {
          return [...refused];
        },
        close: () =>
          new Promise<void>((closed) => {
            for (const s of sockets) s.destroy();
            server.close(() => closed());
          })
      });
    });
  });
}
