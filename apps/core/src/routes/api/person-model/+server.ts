import { memory } from '@uuli/memory';
import { error, json } from '@sveltejs/kit';
import { sayWrong, undoWrong, type WrongUndo } from '#lib/server/corrections.ts';
import type { CareStatus, CareWas } from '#lib/server/cares/store.ts';
import { openGate } from '#lib/server/gate/index.ts';
import {
  answerOf,
  readPersonModel,
  sentParts,
  type ModelRef,
  type PersonModelView
} from '#lib/server/person-model.ts';

/**
 * The summary who_am_i would send now, read through its own gate and seal, so the screen shows the
 * words the AI gets. Nothing leaves, so no ledger row.
 */
async function summaryNow(): Promise<PersonModelView> {
  const gate = await openGate('mcp:who_am_i');
  const limited = (met: boolean, text: string): PersonModelView => ({
    countsOnly: true,
    met,
    parts: [],
    left: [text],
    held: false
  });
  if (!gate.fullText) {
    // Ask the gate for counts without assembling a private summary.
    const met = !!(await (await memory()).latestReveal());
    return limited(met, (await gate.sealValue({})).text);
  }
  const now = new Date();
  const model = await readPersonModel(gate, now);
  if (!model) return { met: false, parts: [], left: [], held: false };
  const sealed = await gate.sealValue(answerOf(model, now));
  // Permission may have changed while the summary was being built.
  if (sealed.countsOnly) return limited(true, sealed.text);
  return { met: true, ...sentParts(model, sealed.text), held: gate.withheld().length > 0 };
}

/** What your AI hears about you (What matters): the summary, each line with what That's wrong changes. */
export async function GET() {
  return json(await summaryNow());
}

type Fields = { [key: string]: unknown };
const isFields = (v: unknown): v is Fields =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';
const timeOrNull = (v: unknown): v is string | null =>
  v === null || (typeof v === 'string' && !Number.isNaN(Date.parse(v)));

/** Every key `v` has is one of `keys`: a shape carrying anything more is not one Uuli gave. */
function onlyKeys(v: Fields, keys: string[]): boolean {
  return Object.keys(v).every((k) => keys.includes(k));
}

/** A line's ref as the GET gave it: exactly one of claim, care or line. */
function refOf(v: unknown): ModelRef | null {
  if (!isFields(v) || Object.keys(v).length !== 1) return null;
  if (text(v.claim)) return { claim: v.claim };
  if (text(v.care)) return { care: v.care };
  if (text(v.line)) return { line: v.line };
  return null;
}

const CARE_WAS: readonly CareStatus[] = ['inferred', 'confirmed', 'adjusted', 'declined'];

function careWas(v: unknown): CareWas | null {
  if (!isFields(v) || !onlyKeys(v, ['status', 'answer', 'answered', 'skips', 'ask_after']))
    return null;
  const { status, answer, answered, skips, ask_after } = v;
  if (!CARE_WAS.includes(status as CareStatus)) return null;
  if (answer !== null && answer !== 'yes' && answer !== 'most') return null;
  if (!timeOrNull(answered) || !timeOrNull(ask_after)) return null;
  if (typeof skips !== 'number' || !Number.isInteger(skips) || skips < 0) return null;
  return { status: status as CareStatus, answer, answered, skips, ask_after };
}

/** An Undo as That's wrong answered it. */
function undoOf(v: unknown): WrongUndo | null {
  if (!isFields(v)) return null;
  if (onlyKeys(v, ['change']))
    return typeof v.change === 'number' && Number.isInteger(v.change) && v.change > 0
      ? { change: v.change }
      : null;
  if (text(v.care) && onlyKeys(v, ['care', 'was'])) {
    const was = careWas(v.was);
    return was && { care: v.care, was };
  }
  return null;
}

/**
 * `{ wrong: ref }` is That's wrong on a line the summary sends now and answers `{ ok, undo }`;
 * `{ undo }` puts it back. A line no longer sent, or a change that fails, answers 409.
 */
export async function POST({ request }) {
  const body: unknown = await request.json().catch(() => null);
  if (isFields(body) && onlyKeys(body, ['wrong']) && 'wrong' in body) {
    const ref = refOf(body.wrong);
    if (!ref) error(400, 'wrong: not a claim, a care or a line');
    const key = JSON.stringify(ref);
    const sent = (await summaryNow()).parts.some((p) =>
      p.lines.some((l) => JSON.stringify(l.ref) === key)
    );
    if (!sent) error(409, 'wrong: your AI does not hear this line now');
    const undo = await sayWrong(ref);
    if (!undo) error(409, 'wrong: not saved');
    return json({ ok: true, undo });
  }
  if (isFields(body) && onlyKeys(body, ['undo']) && 'undo' in body) {
    const undo = undoOf(body.undo);
    if (!undo) error(400, "undo: not one That's wrong gave");
    if (!(await undoWrong(undo))) error(409, 'undo: nothing to put back');
    return json({ ok: true });
  }
  error(400, 'Send { wrong } or { undo }.');
}
