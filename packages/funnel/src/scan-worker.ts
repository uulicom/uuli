// The scan on a thread of its own: decoding a music library, parsing a browser's
// history and walking folders are long stretches of work, and on the server's thread they stopped
// the app from answering. `scan-thread.ts` starts this, hands it what to read, and passes the
// progress, the log and the items back. Messages the caller is still reading arrive later.
import { parentPort, workerData } from 'node:worker_threads';
import type { AccessChoice } from '@uuli/contract';
import type { Msg } from './messages/read.ts';
import { runScan } from './scan.ts';

interface Start {
  choice: AccessChoice;
  home?: string;
  now?: string;
  timeoutMs?: number;
  /** Messages come later, in a `messages` message, or not at all. */
  messages: 'none' | 'later';
}

const start = workerData as Start;
let given: (list: Msg[]) => void = () => {};
let failed: (e: Error) => void = () => {};
const messages =
  start.messages === 'later'
    ? new Promise<Msg[]>((resolve, reject) => {
        given = resolve;
        failed = reject;
      })
    : undefined;
messages?.catch(() => {});
parentPort?.on(
  'message',
  (m: { type: 'messages'; list: Msg[] } | { type: 'messages-failed'; error: string }) => {
    if (m.type === 'messages') given(m.list);
    else failed(new Error(m.error));
  }
);

runScan(start.choice, (progress) => parentPort?.postMessage({ type: 'progress', progress }), {
  home: start.home,
  now: start.now ? new Date(start.now) : undefined,
  timeoutMs: start.timeoutMs,
  messages,
  log: (msg) => parentPort?.postMessage({ type: 'log', msg })
}).then(
  (items) => parentPort?.postMessage({ type: 'done', items }),
  (e: unknown) =>
    parentPort?.postMessage({ type: 'failed', error: e instanceof Error ? e.message : String(e) })
);
