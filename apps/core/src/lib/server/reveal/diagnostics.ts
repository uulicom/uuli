// Local test builds only. Nothing from this file is added to a prompt, an API or memory.
import { appendFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { SOURCE_KINDS, type Reveal } from '@uuli/contract';
import { logsDir } from '@uuli/platform';

declare const __UULI_LOCAL_REVEAL_DIAGNOSTICS__: boolean;

type Counts = Record<string, number>;
type NameSource = 'contacts' | 'chat' | 'conflicting-cards' | 'unnamed';
type Event =
  | { step: 'start' | 'failed' }
  | {
      step: 'person';
      subjects: number[];
      nameSource: NameSource;
      form: 'number' | 'role' | 'neutral' | 'name';
      weeks: number;
      matchedIds: number;
      roleSource: 'told' | 'people-page' | 'reveal' | 'unsettled' | 'none';
    }
  | {
      step: 'sample';
      purpose:
        | 'pack-source'
        | 'pack-person'
        | 'pack-group'
        | 'summary-topic'
        | 'summary-own'
        | 'summary-prompt'
        | 'summary-person';
      eligibleRows: number;
      distinctExamples: number;
      picked: number;
      within7Days: number;
      within30Days: number;
      dated: number;
    }
  | {
      step: 'packs';
      topicsReady: number;
      topicLines: number;
      linesByPack: Counts;
      messageExamples: number;
      repeatedSamplesRemoved: number;
      gateHeldLines: number;
    }
  | {
      step: 'render-names';
      path: 'packs' | 'summary' | 'early-summary';
      restored: number;
      unresolved: number;
    }
  | {
      step: 'relation';
      subjects: number[];
      outcome:
        'accepted' | 'address' | 'third-party' | 'invalid-basis' | 'uncited' | 'wrong-speaker';
    }
  | { step: 'writer'; proposed: number; kept: number; proposedRoles: number; acceptedRoles: number }
  | {
      step: 'saved';
      path: 'packs' | 'summary' | 'early-summary' | 'local';
      observations: { subjects: number[]; receipts: { source: string; example: number }[] }[];
    };

export interface RevealDiagnostics {
  record(event: Event): void;
  subjects(ids: readonly string[]): number[];
  saved(path: Extract<Event, { step: 'saved' }>['path'], reveal: Reveal): void;
}

/** A fresh numbering per run: two observations citing the same subject or receipt share a number. */
function numberIn(book: Map<string, number>, key: string): number {
  if (!book.has(key)) book.set(key, book.size + 1);
  return book.get(key)!;
}

/** The normal build always takes the off branch, regardless of the runtime environment. */
export function localRevealDiagnostics(run: string): RevealDiagnostics | undefined {
  if (
    typeof __UULI_LOCAL_REVEAL_DIAGNOSTICS__ === 'undefined' ||
    !__UULI_LOCAL_REVEAL_DIAGNOSTICS__
  )
    return;
  return openRevealReport(join(logsDir(), 'Reveal diagnostics'), run);
}

/** The directory is the machine's opt-in. Never create it as a side effect of running a reveal. */
export function openRevealReport(directory: string, run: string): RevealDiagnostics | undefined {
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(run)) return;
  const file = join(directory, run + '.jsonl');
  try {
    writeFileSync(
      file,
      JSON.stringify({ version: 1, step: 'start', at: new Date().toISOString() }) + '\n',
      { flag: 'wx', mode: 0o600 }
    );
  } catch {
    return;
  }
  const ids = new Map<string, number>();
  const subjects = (keys: readonly string[]) => keys.map((key) => numberIn(ids, key));
  const record = (event: Event) => {
    try {
      appendFileSync(file, JSON.stringify({ ...event, at: new Date().toISOString() }) + '\n', {
        flag: 'a',
        mode: 0o600
      });
    } catch {
      // A full disk or a disabled diagnostic must never interrupt a reveal.
    }
  };
  return {
    record,
    subjects,
    saved(path, reveal) {
      const receipts = new Map<string, number>();
      record({
        step: 'saved',
        path,
        observations: reveal.observations.map((o) => ({
          subjects: subjects(o.about ?? []),
          receipts: o.evidence.map((e) => ({
            source: SOURCE_KINDS.includes(e.source) ? e.source : 'unknown',
            example: numberIn(receipts, JSON.stringify([e.source, e.detail]))
          }))
        }))
      });
    }
  };
}
