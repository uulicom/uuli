// Codex and Grok launch this with Uuli's Node, including from Finder launches.
// stdout belongs to JSON-RPC. Never print a key, a request or a command failure.
import { execFileSync } from 'node:child_process';
import { request } from 'node:http';
import { createInterface } from 'node:readline';

const id = process.argv[2];
if (!/^[a-f0-9]{32}$/.test(id)) process.exit(1);
const port = Number(process.argv[3]);
if (!Number.isInteger(port) || port < 1 || port > 65535) process.exit(1);

/** @param {string} line */
function forward(line) {
  const token = execFileSync(
    '/usr/bin/security',
    ['find-generic-password', '-s', 'ai.uuli.mcp', '-a', 'uuli-' + id, '-w'],
    { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }
  ).trim();
  if (!token) throw new Error();
  return new Promise((resolve, reject) => {
    // Fixed loopback destination. No HTTP proxy, redirects or client-supplied headers.
    const req = request(
      {
        host: '127.0.0.1',
        port,
        path: '/mcp',
        method: 'POST',
        agent: false,
        signal: AbortSignal.timeout(30000),
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          Authorization: 'Bearer ' + token
        }
      },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => (body += chunk));
        res.on('error', reject);
        res.on('end', () =>
          res.statusCode === 200 || res.statusCode === 202 ? resolve(body) : reject()
        );
      }
    );
    req.on('error', reject);
    req.end(line);
  });
}

for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue;
  let id = null;
  try {
    const message = JSON.parse(line);
    id = message.id;
    const body = await forward(line);
    if (id === undefined) continue;
    const reply = JSON.parse(body);
    if (reply.id !== id || reply.jsonrpc !== '2.0') throw new Error();
    console.log(JSON.stringify(reply));
  } catch {
    if (id !== undefined)
      console.log(
        JSON.stringify({
          jsonrpc: '2.0',
          id,
          error: { code: -32000, message: 'Open Uuli and check the connection in Settings.' }
        })
      );
  }
}
