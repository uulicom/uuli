// Runs the scanners the user chose, in parallel, each under its own timeout.
// One scanner failing never fails the scan; it reports 'error' and returns nothing.
// A scanner that names a part it could not read reports 'partial' with what it missed.
// A scanner that does not work on this system is skipped with the reason, unrun.
import { homedir } from 'node:os';
import { isAbsolute, resolve } from 'node:path';
import type {
  AccessChoice,
  DeepChoice,
  Missed,
  RawItem,
  ScanProgress,
  SourceKind
} from '@uuli/contract';
import { DEEP_SWITCHES, SOURCE_KINDS } from '@uuli/contract';
import { capabilities, isSandboxed, os as thisOs, type Os } from '@uuli/platform';
import type { Msg } from './messages/read.ts';
import { SCANNERS } from './scanners/index.ts';
import { expandHome, fmt } from './util/fs.ts';
import { ScanSkipped, type ScanContext, type Scanner } from './types.ts';

// Deep reads (document text, full history) take longer than names and counts did.
export const SCANNER_TIMEOUT_MS = 180_000;

export interface ScanOptions {
  /**
   * The home folder to read. Required in a sandbox (`isSandboxed`: a test, or UULI_SANDBOX=1) and
   * under the eval (`UULI_SCAN_HOME` set); elsewhere it defaults to this Mac's home.
   */
  home?: string;
  now?: Date;
  /**
   * Messages the caller read, or is reading; the messages scanner uses these instead of reading.
   */
  messages?: Msg[] | Promise<Msg[]>;
  /** Replaces scanners by kind. Tests use it; the app does not. */
  scanners?: Partial<Record<SourceKind, Scanner>>;
  timeoutMs?: number;
  /** The system whose capabilities decide which scanners run. Tests use it; the app does not. */
  os?: Os;
  /** Receives each scanner's log lines, prefixed with its kind. */
  log?: (msg: string) => void;
}

class ScanTimeout extends Error {}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new ScanTimeout(`took longer than ${ms / 1000} s`)), ms);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

export async function runScan(
  choice: AccessChoice,
  onProgress: (p: ScanProgress) => void,
  opts: ScanOptions = {}
): Promise<RawItem[]> {
  // A default home is how a sandbox or the eval would read the real Mac by omission. The eval
  // sets UULI_SCAN_HOME. The app is never sandboxed (the shell sets UULI_HOME, not UULI_SANDBOX),
  // and it always passes a home.
  if (opts.home === undefined && (isSandboxed() || process.env.UULI_SCAN_HOME)) {
    throw new Error(
      'runScan needs opts.home in a sandbox or the eval, so it never reads this Mac by default'
    );
  }
  const home = opts.home ?? homedir();
  const now = opts.now ?? new Date();
  const timeoutMs = opts.timeoutMs ?? SCANNER_TIMEOUT_MS;
  const can = capabilities(opts.os ?? thisOs).features;
  const folders = [
    ...new Set(
      choice.folders
        .map((f) => expandHome(f.trim(), home))
        .filter((f) => f && isAbsolute(f))
        .map((f) => resolve(f))
    )
  ];
  const titlesOnly = (choice.titlesOnly ?? [])
    .map((f) => expandHome(f.trim(), home))
    .filter((f) => f && isAbsolute(f))
    .map((f) => resolve(f));
  // Built from the contract's one list, which its type check makes cover every DeepChoice key,
  // so no switch is left out (and read as off).
  const deep = Object.fromEntries(
    DEEP_SWITCHES.map((key) => [key, !!choice.deep?.[key]])
  ) as Required<DeepChoice>;
  const report = (p: ScanProgress) => {
    try {
      onProgress(p);
    } catch {
      // A broken progress listener must not stop the scan.
    }
  };

  const results = await Promise.all(
    SOURCE_KINDS.map(async (kind): Promise<RawItem[]> => {
      const scanner = opts.scanners?.[kind] ?? SCANNERS[kind];
      if (!choice.sources[kind]) {
        report({ source: kind, phase: 'skipped', message: 'Not chosen' });
        return [];
      }
      const cap = can[kind];
      if (!cap.available) {
        report({ source: kind, phase: 'skipped', message: cap.reason, count: 0 });
        return [];
      }
      report({ source: kind, phase: 'start', message: `Reading ${scanner.label.toLowerCase()}` });
      const missed: Missed[] = [];
      const ctx: ScanContext = {
        home,
        folders,
        titlesOnly,
        now,
        deep,
        messages: opts.messages,
        log: (msg) => opts.log?.(`${kind}: ${msg}`),
        missed: (part, why) => missed.push({ part, why })
      };
      try {
        const items = await withTimeout(scanner.run(ctx), timeoutMs);
        const message = scanner.summarize?.(items) ?? `Read ${fmt(items.length)} items`;
        report(
          missed.length
            ? { source: kind, phase: 'partial', message, count: items.length, missed }
            : { source: kind, phase: 'done', message, count: items.length }
        );
        return items;
      } catch (err) {
        if (err instanceof ScanSkipped) {
          report({ source: kind, phase: 'skipped', message: err.message, count: 0 });
        } else if (err instanceof ScanTimeout) {
          report({ source: kind, phase: 'error', message: `Stopped: ${err.message}`, count: 0 });
        } else {
          const why = err instanceof Error ? err.message.split('\n')[0].slice(0, 120) : 'unknown';
          ctx.log(`failed: ${why}`);
          report({ source: kind, phase: 'error', message: 'Could not read this source', count: 0 });
        }
        return [];
      }
    })
  );
  return results.flat();
}
