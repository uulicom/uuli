// JSON-RPC over stdio. No process can be reused across registered providers.

import { activeDeadline } from '../../decision-time.ts';
import { sharingSignal } from '../../mcp-grants.ts';
import type { DriverHost } from '../chat-driver.ts';
import { parseObject } from '../tools-used.ts';

export type Row = Record<string, unknown>;
export const obj = (x: unknown): Row =>
  x && typeof x === 'object' && !Array.isArray(x) ? (x as Row) : {};
export const str = (x: unknown) => (typeof x === 'string' ? x : '');
export const idle = new Map<string, Front>();
const failure = () => new Error('ACP session ended.');
const STARTUP_NOISE_BYTES = 16 * 1024;
const STARTUP_NOISE_LINES = 64;

// Classify authentication errors without surfacing or logging raw provider messages.
export function isAuthError(error: unknown): boolean {
  const row = obj(error);
  if (row.code === -32000) return true;
  const text = [str(row.message), str(obj(row.data).message), str(obj(row.data).reason)].join(' ');
  return /\b(?:unauthenticated|unauthorized|not logged in|login required|sign in|authentication required|auth(?:entication)? failed|invalid api key|missing api key|no credentials|token expired)\b/i.test(
    text
  );
}

export class Front {
  child: ReturnType<DriverHost['start']>;
  capabilities?: Row;
  stopped = false;
  receivedFrame = false;
  sawStartupNoise = false;
  closeProcess?: () => void;
  timer?: NodeJS.Timeout;
  sharing?: AbortSignal;
  unpark() {
    clearTimeout(this.timer);
    this.sharing?.removeEventListener('abort', this.stop);
    this.sharing = undefined;
  }
  next = 0;
  waiting?: { id: number; resolve: (r: Row) => void; reject: (e: Error) => void };
  message?: (frame: Row) => void;
  constructor(host: DriverHost) {
    this.child = host.start();
    let noiseBytes = 0;
    let noiseLines = 0;
    const lineReceived = (raw: string) => {
      try {
        const line = raw.replace(/\r$/, '');
        if (!line.trim()) return;
        const frame = parseObject(line);
        if (!frame || frame.jsonrpc !== '2.0') {
          if (
            !this.receivedFrame &&
            noiseLines < STARTUP_NOISE_LINES &&
            noiseBytes + line.length <= STARTUP_NOISE_BYTES
          ) {
            noiseLines++;
            noiseBytes += line.length;
            this.sawStartupNoise = true;
            return;
          }
          return this.stop();
        }
        if (!this.message) return this.stop();
        this.receivedFrame = true;
        if (frame.method) return this.message(frame);
        const waiting = this.waiting;
        if (!waiting || waiting.id !== frame.id) return this.stop();
        this.waiting = undefined;
        if (frame.error) {
          this.message(frame);
          waiting.reject(failure());
        } else waiting.resolve(obj(frame.result));
      } catch {
        this.stop();
      }
    };
    let pending = '';
    const maximum = 4 * 1024 * 1024;
    // Bound an unfinished frame too. Streaming TextDecoder boundaries are handled by Node.
    this.child.stdout.setEncoding('utf8');
    this.child.stdout.on('data', (chunk: string) => {
      if (this.stopped) return;
      pending += chunk;
      let end;
      while ((end = pending.indexOf('\n')) >= 0) {
        if (end > maximum) return this.stop();
        lineReceived(pending.slice(0, end));
        if (this.stopped) return;
        pending = pending.slice(end + 1);
      }
      if (pending.length > maximum) this.stop();
    });
    this.child.stdout.once('error', this.stop);
    this.child.stdout.once('end', this.stop);
    this.child.stdout.once('close', this.stop);
    this.child.once('exit', this.stop);
    this.child.on('error', this.stop);
    this.child.stdin.on('error', this.stop);
  }
  stop = () => {
    if (this.stopped) return;
    this.stopped = true;
    this.unpark();
    for (const [key, front] of idle) if (front === this) idle.delete(key);
    this.waiting?.reject(failure());
    this.waiting = undefined;
    this.message = undefined;
    this.closeProcess?.();
  };
  send(frame: Row) {
    if (!this.stopped) this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...frame }) + '\n');
  }
  async request(method: string, params: Row, timeout = 20_000) {
    if (this.stopped || this.waiting) throw failure();
    const id = ++this.next;
    const timer = timeout ? activeDeadline(timeout, this.stop) : undefined;
    try {
      return await new Promise<Row>((resolve, reject) => {
        this.waiting = { id, resolve, reject };
        this.send({ id, method, params });
      });
    } finally {
      timer?.stop();
    }
  }
  park(key: string, host: DriverHost) {
    this.message = undefined;
    if (this.stopped || !host.detach || idle.size >= 4 || idle.has(key)) return this.stop();
    this.closeProcess ??= host.detach();
    this.sharing = sharingSignal();
    if (this.sharing.aborted) return this.stop();
    this.sharing.addEventListener('abort', this.stop, { once: true });
    idle.set(key, this);
    this.timer = setTimeout(this.stop, 60_000);
    this.timer.unref();
  }
}

export function closePool() {
  for (const front of idle.values()) front.stop();
}

export async function initialize(front: Front) {
  if (front.capabilities) return;
  const init = await front.request('initialize', {
    protocolVersion: 1,
    clientCapabilities: {},
    clientInfo: { name: 'Uuli', version: '1' }
  });
  if (init.protocolVersion !== 1) throw failure();
  front.capabilities = obj(init.agentCapabilities);
  return obj(init.agentInfo);
}
