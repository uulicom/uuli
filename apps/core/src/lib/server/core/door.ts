// Apply source boundaries and protected file rules before writing to the log.
import type {
  GuardDecision,
  Guardrail,
  JsonValue,
  Source,
  UuliEvent,
  Withheld
} from '@uuli/contract';
import { credentialName } from '@uuli/funnel';
import { breathe, memory } from '@uuli/memory';
import { scanReporter } from '../scan-records.ts';
import { openForgotten, webOfEvent } from '../item-marks.ts';

/**
 * Admits events in order, excluding forgotten pages and protected files.
 * Throws, writing nothing, when an event names another source: Forget finds events by source.
 */
export async function admit(
  source: { id: string; runs: Source['runs'] },
  events: UuliEvent[]
): Promise<{ admitted: number; withheld: Withheld[]; written: UuliEvent[]; skipped?: number }> {
  const stray = events.find((e) => e.source !== source.id);
  if (stray) {
    throw new Error(
      `The ${source.id} source cannot admit ${stray.id}, which names ${stray.source}`
    );
  }
  const mem = await memory();

  // A page or site the user forgot is never logged again (`item-marks.ts`). Not counted as held:
  // no rule held it, and it is already gone.
  const forgotten = await openForgotten();
  const written: UuliEvent[] = [];
  const withheld = new Map<string, number>();
  for (const event of events) {
    await breathe();
    const web = webOfEvent(event);
    if (web && forgotten(web)) continue;
    const decision = doorDecision(event, source, []);
    if (decision.action === 'drop') {
      // `decide` names the category of every rule that drops; 'custom' is its own word for none.
      const category = decision.category ?? 'custom';
      withheld.set(category, (withheld.get(category) ?? 0) + 1);
    } else {
      written.push(event);
    }
  }
  const rejected = new Set<UuliEvent>();
  const report = scanReporter();
  const admitted = await mem.appendEvents(
    written,
    source.runs === 'scan'
      ? (event, code, skip) => {
          if (skip) rejected.add(event);
          const item = event.body.item;
          report(
            event.source,
            item && typeof item === 'object' && 'kind' in item ? item.kind : event.kind,
            skip ? 'skipped' : 'failed',
            code
          );
        }
      : undefined
  );
  return {
    admitted,
    ...(rejected.size ? { skipped: rejected.size } : {}),
    withheld: [...withheld].map(([category, count]) => ({ category, count })),
    written: rejected.size ? written.filter((e) => !rejected.has(e)) : written
  };
}

/** Explicit file exclusions apply at import and when revisiting stored scan events. */
export function doorDecision(
  event: Pick<UuliEvent, 'body' | 'handles' | 'kind'>,
  source: { runs: Source['runs'] },
  _stored: Guardrail[]
): GuardDecision {
  const item = event.body.item;
  if (
    source.runs === 'scan' &&
    item &&
    typeof item === 'object' &&
    !Array.isArray(item) &&
    item.kind === 'file' &&
    typeof item.label === 'string'
  ) {
    const facts = item.facts;
    const bytes =
      facts && typeof facts === 'object' && !Array.isArray(facts) ? facts.bytes : undefined;
    if (credentialName(item.label, typeof bytes === 'number' ? bytes : undefined))
      return { action: 'drop', category: 'credentials' };
  }
  return { action: 'keep' };
}

/** Text-only events follow the same policy as stored events. */
export async function judge(
  source: { runs: Source['runs'] },
  body: { [key: string]: JsonValue }
): Promise<GuardDecision> {
  return doorDecision({ body, handles: [], kind: 'text' }, source, []);
}
