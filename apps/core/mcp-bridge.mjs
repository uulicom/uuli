// Connected AI apps launch this with Uuli's Node. The registration names a profile, never a key.
// stdout belongs to JSON-RPC. Never print a key, a request or a command failure.
import { execFileSync } from 'node:child_process';
import { request } from 'node:http';
import { createInterface } from 'node:readline';

// An already-open client can still hold the old port-only command. Never guess its profile.
const profile = process.argv[2];
const legacy = /^\d+$/.test(profile) && !process.argv[3];
if (!legacy && !/^[a-f0-9]{32}$/.test(profile)) process.exit(1);
const port = Number(legacy ? profile : process.argv[3]);
if (!Number.isInteger(port) || port < 1 || port > 65535) process.exit(1);

/**
 * @param {string} line
 * @param {boolean} initialize
 */
async function forward(line, initialize) {
  const account = 'uuli-' + profile;
  const token =
    process.platform === 'win32' || process.platform === 'linux'
      ? await (
          await import('@uuli/platform')
        ).readSecret({ service: 'ai.uuli.mcp', account }, { strict: true })
      : execFileSync(
          '/usr/bin/security',
          ['find-generic-password', '-s', 'ai.uuli.mcp', '-a', account, '-w'],
          { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }
        ).trim();
  if (typeof token !== 'string' || !token || !token.startsWith(profile + '.')) throw new Error();
  if (process.platform === 'linux' && !/^[a-f0-9]{32}\.[a-zA-Z0-9_-]{43}$/.test(token))
    throw new Error();
  // Only initialization is safe to retry while Uuli starts. Never replay a tool call.
  for (const delay of [0, 200, 400, 800, 1600]) {
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
    try {
      return await post(line, token);
    } catch (error) {
      if (
        !initialize ||
        !(error instanceof Error && 'code' in error && error.code === 'ECONNREFUSED')
      )
        throw error;
    }
  }
  throw new Error();
}

/**
 * @param {string} line
 * @param {string} token
 */
function post(line, token) {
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
    if (legacy) throw new Error();
    const body = await forward(line, message.method === 'initialize');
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
          error: {
            code: -32000,
            message: legacy
              ? 'This session uses an older Uuli connection. Reconnect in Uuli Settings under AI providers, then reload tools or start a new session.'
              : 'Open Uuli, check this profile under AI providers, then reload tools or start a new session.'
          }
        })
      );
  }
}
