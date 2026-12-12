// The door: the one way into the log. Every event passes the store guard here before it is
// written. What a never-store rule or a secret catches is counted and never written; a hidden
// event is written, since hiding is worked out from the rules whenever memory is rebuilt.
import type {
  GuardDecision,
  Guardrail,
  JsonValue,
  RawItem,
  SensitiveCategory,
  Source,
  UuliEvent,
  Withheld
} from '@uuli/contract';
import { decide, decideText, looksLikeOneTimeCode, looksSecret, rulesFor } from '@uuli/funnel';
import { breathe, memory } from '@uuli/memory';
import { openForgotten, webOfEvent } from '../item-marks.ts';

/**
 * Guards one source's events and logs those its store rules let through (`doorDecision`). A scan
 * source keeps out every built-in category left on; a clock or live source only the user's
 * never-store rules and credentials, since the categories govern what reaches the AI, not the
 * user's own day. `admitted` counts new rows; `written` is every event let through, in order.
 * Throws, writing nothing, when an event names another source: Forget finds events by source.
 */
export async function admit(
  source: { id: string; runs: Source['runs'] },
  events: UuliEvent[]
): Promise<{ admitted: number; withheld: Withheld[]; written: UuliEvent[] }> {
  const stray = events.find((e) => e.source !== source.id);
  if (stray) {
    throw new Error(
      `The ${source.id} source cannot admit ${stray.id}, which names ${stray.source}`
    );
  }
  const mem = await memory();
  const stored = await mem.guardrails();
  // A page or site the user forgot is never logged again (`item-marks.ts`). Not counted as held:
  // no rule held it, and it is already gone.
  const forgotten = await openForgotten();
  const written: UuliEvent[] = [];
  const withheld = new Map<string, number>();
  for (const event of events) {
    await breathe();
    const web = webOfEvent(event);
    if (web && forgotten(web)) continue;
    const decision = doorDecision(event, source, stored);
    if (decision.action === 'drop') {
      // `decide` names the category of every rule that drops; 'custom' is its own word for none.
      const category = decision.category ?? 'custom';
      withheld.set(category, (withheld.get(category) ?? 0) + 1);
    } else {
      written.push(event);
    }
  }
  return {
    admitted: await mem.appendEvents(written),
    withheld: [...withheld].map(([category, count]) => ({ category, count })),
    written
  };
}

/**
 * The door's decision for one event, used by `admit` and by the never-store purge. Pure. A scanned
 * item is judged as the scan judged it; any other event as text, secret check first.
 */
export function doorDecision(
  event: Pick<UuliEvent, 'body' | 'handles' | 'kind'>,
  source: { runs: Source['runs'] },
  stored: Guardrail[]
): GuardDecision {
  const rules = doorRules(source, stored);
  const item = source.runs === 'scan' ? scannedItem(event) : null;
  if (item) return decide(item, rules);
  // A malformed scan record can still identify a credential file by name.
  const raw = event.body.item;
  if (
    source.runs === 'scan' &&
    raw &&
    typeof raw === 'object' &&
    !Array.isArray(raw) &&
    typeof raw.label === 'string'
  )
    return guardText({ ...event, handles: [...(event.handles ?? []), raw.label] }, rules);
  return guardText(event, rules);
}

/** The store rules a source's events pass: a scan's, or the day's for a clock or live source. */
function doorRules(source: { runs: Source['runs'] }, stored: Guardrail[]): Guardrail[] {
  return rulesFor(source.runs === 'scan' ? 'scan' : 'day', stored);
}

/**
 * A scan event's item, when its body holds one with the fields the guard reads. Anything else
 * is guarded as text, so a malformed item is still checked, word by word.
 */
function scannedItem(event: Pick<UuliEvent, 'body'>): RawItem | null {
  const item = event.body.item;
  if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
  const { label, key, text, tokens, body } = item;
  const readable =
    typeof label === 'string' &&
    typeof key === 'string' &&
    typeof text === 'string' &&
    (tokens === undefined ||
      (Array.isArray(tokens) && tokens.every((t) => typeof t === 'string'))) &&
    (body === undefined || typeof body === 'string');
  // Checked just above: every field `decide` reads (label, key, text, tokens, body) has its type.
  return readable ? (item as unknown as RawItem) : null;
}

/**
 * What the door would decide for a body from this source, writing nothing: for words that are
 * stored outside the log but must pass the same door as the log's own events.
 */
export async function judge(
  source: { runs: Source['runs'] },
  body: { [key: string]: JsonValue }
): Promise<GuardDecision> {
  return guardText({ body, handles: [] }, doorRules(source, await (await memory()).guardrails()));
}

/** The kinds of event a person or a service sends: where a one-time code arrives. */
const SENT_KINDS = new Set(['message', 'alert']);

/** The secret check, then the rules, on everything an event would store and its handles. */
function guardText(
  event: Pick<UuliEvent, 'body' | 'handles'> & { kind?: string },
  rules: Guardrail[]
): GuardDecision {
  const text = eventText(event.body);
  // A key is always kept out. A sign-in code only in messages and alerts, where codes arrive, so
  // a file named like "Security code review" is not taken for one.
  if (looksSecret(text) || (SENT_KINDS.has(event.kind ?? '') && looksLikeOneTimeCode(text)))
    return { action: 'drop', category: 'credentials' satisfies SensitiveCategory };
  return decideText({ text, handles: event.handles }, rules);
}

/**
 * Every string a body holds, one per line, nested ones included: the guard reads all of what
 * the log would store.
 */
function eventText(value: JsonValue): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(eventText).join('\n');
  if (value && typeof value === 'object') return Object.values(value).map(eventText).join('\n');
  return '';
}
