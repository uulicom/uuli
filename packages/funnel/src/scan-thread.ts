// `runScan` off the server's thread: the same scan, run in `scan-worker.ts`, with the
// same progress and the same items. A test that swaps scanners or the system, or runs under
// node --test, scans in place, since functions cannot cross to another thread.
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import type { AccessChoice, RawItem, ScanProgress } from '@uuli/contract';
import { runScan, type ScanOptions } from './scan.ts';

export async function runScanOffThread(
  choice: AccessChoice,
  onProgress: (p: ScanProgress) => void,
  opts: ScanOptions = {}
): Promise<RawItem[]> {
  const here = fileURLToPath(import.meta.url);
  // In development this file is TypeScript; in the app it was staged as JavaScript beside it.
  const file = join(dirname(here), here.endsWith('.ts') ? 'scan-worker.ts' : 'scan-worker.js');
  if (opts.scanners || opts.os || process.env.NODE_TEST_CONTEXT || !existsSync(file))
    return runScan(choice, onProgress, opts);
  const worker = new Worker(file, {
    workerData: {
      choice,
      home: opts.home,
      now: opts.now?.toISOString(),
      timeoutMs: opts.timeoutMs,
      messages: opts.messages ? 'later' : 'none'
    }
  });
  if (opts.messages)
    Promise.resolve(opts.messages).then(
      (list) => worker.postMessage({ type: 'messages', list }),
      (e: unknown) =>
        worker.postMessage({
          type: 'messages-failed',
          error: e instanceof Error ? e.message : String(e)
        })
    );
  try {
    return await new Promise<RawItem[]>((resolve, reject) => {
      worker.on(
        'message',
        (
          m:
            | { type: 'progress'; progress: ScanProgress }
            | { type: 'log'; msg: string }
            | { type: 'done'; items: RawItem[] }
            | { type: 'failed'; error: string }
        ) => {
          if (m.type === 'progress') {
            try {
              onProgress(m.progress);
            } catch {
              // A broken progress listener must not stop the scan.
            }
          } else if (m.type === 'log') opts.log?.(m.msg);
          else if (m.type === 'done') resolve(m.items);
          else reject(new Error(m.error));
        }
      );
      worker.on('error', reject);
      worker.on('exit', (code) => reject(new Error(`the scan thread exited with ${code}`)));
    });
  } finally {
    void worker.terminate();
  }
}
