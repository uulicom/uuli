// Standalone stdio-to-Unix-socket bridge for POSIX ACP agents without HTTP MCP.
// Runs inside the ACP sandbox and forwards only JSON-RPC lines to Core's per-turn socket.
import { readFileSync, unlinkSync } from 'node:fs';
import { createConnection } from 'node:net';
import { dirname, join } from 'node:path';

const MAX = 4 * 1024 * 1024;
const sockPath = process.argv[2];
if (!sockPath) process.exit(1);

const tokenPath = join(dirname(sockPath), 'm.tok');
let token = '';
try {
  token = readFileSync(tokenPath, 'utf8').trim();
} catch {
  process.exit(1);
}
try {
  unlinkSync(tokenPath);
} catch {
  // Ignore if already removed by shutdown.
}
if (!/^[a-f0-9]{64}$/.test(token)) process.exit(1);

const socket = createConnection({ path: sockPath });
const stop = (code = 0) => {
  socket.destroy();
  process.exit(code);
};

socket.once('connect', () => {
  socket.write(token + '\n');
  let inPending = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    inPending += chunk;
    let end;
    while ((end = inPending.indexOf('\n')) >= 0) {
      if (end > MAX) return stop(1);
      const line = inPending.slice(0, end).replace(/\r$/, '');
      inPending = inPending.slice(end + 1);
      if (line) socket.write(line + '\n');
    }
    if (inPending.length > MAX) stop(1);
  });
  process.stdin.once('end', () => stop(0));
  process.stdin.once('close', () => stop(0));
  process.stdin.on('error', () => stop(1));
  process.stdin.resume();
});

let outPending = '';
socket.setEncoding('utf8');
socket.on('data', (chunk) => {
  outPending += chunk;
  let end;
  while ((end = outPending.indexOf('\n')) >= 0) {
    if (end > MAX) return stop(1);
    const line = outPending.slice(0, end);
    outPending = outPending.slice(end + 1);
    if (line) process.stdout.write(line + '\n');
  }
  if (outPending.length > MAX) stop(1);
});

socket.once('error', () => stop(1));
socket.once('close', () => stop(0));
process.stdout.on('error', () => stop(0));
