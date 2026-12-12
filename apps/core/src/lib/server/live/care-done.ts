// A care the user says they did, from a chat: the AI calls change_item with the care's id
// ("care:<id>", on its line under What matters to them) and status "done", with `because`, their
// own words this turn. The consent gate checks those words; Uuli marks it done (`doneCare`) and puts
// a card under their line whose Undo puts the last done back. Nothing reads their words.
// docs/decisions/2026-12-09_a-change-acts-on-your-own-words-and-can-always-be-undone.md
import { randomUUID } from 'node:crypto';
import { memory } from '@uuli/memory';
import { doneCare, listCares } from '../cares/store.ts';
import { chatConsent, typedOf, whyWaiting, type ToolCall } from './consent.ts';
import type { LiveRead } from './lines.ts';

/** The id a care's line carries, for change_item: "care:<id>". */
export const CARE_ID = 'care:';

/** Where a care's card goes: the user's line this turn, and what they typed (a `ListTurn`). */
export interface CareTurn {
  line: string | null;
  own: { text: string };
}

/** Whether change_item's id names a care rather than a list item. */
export const isCareId = (id: string): boolean => id.startsWith(CARE_ID);

const nothing = (note: string): LiveRead => ({ heading: '', lines: [], notes: [note] });

/**
 * change_item on a care: only status "done" changes one. The gate first, then the care marked done
 * now and its card under the user's line with Undo. What the AI is told back.
 */
export async function careDone(
  t: CareTurn,
  rawId: string,
  status: string | undefined,
  call: ToolCall,
  now = new Date()
): Promise<LiveRead> {
  const id = rawId.startsWith(CARE_ID) ? rawId.slice(CARE_ID.length) : rawId;
  const care = (await listCares()).find((c) => c.id === id);
  if (!care) return nothing(`Nothing they care about has the id ${rawId}.`);
  if (status !== 'done')
    return nothing('A care changes only to status "done", when they say they did it.');
  const v = chatConsent(call.turn, typedOf(t.own.text), {
    kind: 'note',
    tool: 'change_item',
    undoable: true,
    ...(call.because !== undefined ? { because: call.because } : {}),
    ...(call.said ? { said: call.said } : {})
  });
  if (v.act !== 'act') return nothing(`Nothing changed. ${whyWaiting(v)}`);
  const was = await doneCare(id, now);
  if (was === undefined) return nothing(`Nothing they care about has the id ${rawId}.`);
  const text = `Done: ${care.statement}`;
  if (t.line)
    await (
      await memory()
    ).db.query(
      `update chat_messages set noted = coalesce(noted, '[]'::jsonb) || $2::jsonb
       where id = $1 and role = 'you'`,
      [
        t.line,
        JSON.stringify([
          {
            id: `care:${randomUUID()}`,
            text,
            fresh: false,
            cares: [{ id, done: now.toISOString(), was }],
            tool: 'change_item',
            where: 'What matters to you',
            ...(v.because ? { because: v.because } : {})
          }
        ])
      ]
    );
  return {
    heading: 'Changed just now',
    lines: [
      {
        cite: `change:care:${id}`,
        text: `${text}. Uuli shows it under their message with Undo.`,
        mine: true,
        label: 'What matters to you'
      }
    ],
    notes: []
  };
}
