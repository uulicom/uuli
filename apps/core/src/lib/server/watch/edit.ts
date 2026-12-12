// Change: the user says in plain words what changed about a list item. Their AI reads it with
// today's date and the item. With no AI, or for an item the never-say rules hide from it, nothing
// reads the words: the card's buttons and date picker change it
// (docs/decisions/2026-12-09_the-list-reads-no-words-without-your-ai.md).
import { randomUUID } from 'node:crypto';
import { itemChanged } from '../truth/bind.ts';
import { readDue, type AccessChoice, type Due } from '@uuli/contract';
import { memory } from '@uuli/memory';
import { toolsAllowed } from '../agent-tools.ts';
import { callAi } from '../ai/call.ts';
import { daysAhead, todayLine } from '../today.ts';
import { judge } from '../core/door.ts';
import { openGate, type Gate } from '../gate/index.ts';
import type { Part } from '../gate/types.ts';
import { copyBefore, holdUndo } from '../undo.ts';
import { YOU } from '../you.ts';
import { titleIsUsersOwn } from './context.ts';
import { sayDay, type Keeper } from './keepers.ts';
import { applyChange } from './item-state.ts';
import { mergeInto, openItemsFor } from './path.ts';

export type EditResult =
  | {
      ok: boolean;
      /** One plain line of what Uuli changed: "Due 22 Nov, you're on it." */
      said: string;
      /** What takes the change back (`takeBack`); null when nothing changed. */
      undo: string | null;
    }
  /** The door kept the words out, so nothing changed; `held` names the category, as Remember's. */
  | { ok: false; held: string };

/** What the AI answers. */
interface Answer {
  /** YYYY-MM-DD for a day, YYYY-MM-DDTHH:MM local for a time, or null to leave the date alone. */
  due: string | null;
  clearDue: boolean;
  title: string | null;
  commit: boolean | null;
  status: 'open' | 'done' | 'dismissed' | null;
  /** Who does it now: "you", or the person who has it; null when that does not change. */
  holder?: string | null;
  /** The number of another open item they say is the same thing, or null. */
  same?: number | null;
  said: string;
}

/** What changes: the AI's answer with its due read, or the read the one path already made. */
type Change = Omit<Answer, 'due' | 'same'> & { due: Due | null; same?: string | null };

const SYSTEM = `You reword one item on the user's to-do list from what they say changed. Today is given. Read dates the way a person means them for this item: "11/22" or "11:22" next to "rescheduled" or "completed by" is a date (22 November), not a clock time, unless they clearly mean a time today. Keep the exact minutes they say ("11.30" is 11:30). A date with no time keeps the item's time of day; for an item with no time it is a day. Give due as YYYY-MM-DD for a day, or YYYY-MM-DDTHH:MM in local time. When what they say changes what the job is, give title as a few words that say the job now, in their terms, such as "Reply to Gemma tonight: no, offer next week", never with its date; otherwise title null. This only rewords and moves the item: it stays open, and who agreed to it does not change here (the list has its own buttons for done, yes and no), so commit and status are always null. holder: when they say another person does it now, that person's name as they said it; "you" when it is theirs again; else null. Their other open items are listed by number: when they say this item is the same thing as one of them ("same as Gloria's one"), or it plainly is, give same as that number, else null. said: one short plain sentence telling them what you changed, naming the date as a weekday and date, and saying how you read anything ambiguous. No em-dashes.`;

/** What the AI is told after why its tools are off for an item. */
const NO_TOOL = `Use no tool and never say you did something with one. If they asked for something only a tool could do, set the item's fields and say in said that it was not done.`;

/** For an item whose words are someone else's, when the user's tools are on everywhere else. */
export const TOOLS_OFF_FOR_ITEM = `Your tools are off for this item, because its words come from someone else. ${NO_TOOL}`;

/** For the user's own item that `titleIsUsersOwn` still keeps tools off for: the true reason. */
const TOOLS_OFF_FOR_OWN_ITEM = `Your tools are off for this item: they act only on the user's own promises and reminders. ${NO_TOOL}`;

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['due', 'clearDue', 'title', 'commit', 'status', 'holder', 'same', 'said'],
  properties: {
    same: { type: ['integer', 'null'] },
    holder: { type: ['string', 'null'] },
    due: { type: ['string', 'null'] },
    clearDue: { type: 'boolean' },
    title: { type: ['string', 'null'] },
    commit: { type: ['boolean', 'null'] },
    status: { type: ['string', 'null'], enum: ['open', 'done', 'dismissed', null] },
    said: { type: 'string' }
  }
};

/** What Change says when no AI read the words: nothing changed, and the card's buttons can. */
export const NO_AI_SAID =
  'Nothing changed: Uuli reads what changed only with your AI. Use the date picker or the buttons on the item.';

/** Whether the item's title, detail and sender pass the Change's gate; the user's words skip it. */
async function aiMaySee(
  k: Pick<Keeper, 'title' | 'detail' | 'who'>,
  gate: Gate<'change'>
): Promise<boolean> {
  const text = [k.title, k.detail].filter(Boolean).join('\n');
  return (await gate.keep([{ text, handles: k.who ? [k.who] : [] }])).length > 0;
}

/** What the finder already read from the words (`path.ts`), so Change asks no AI again. */
export interface ReadChange {
  due: Due | null | undefined;
  title: string | null;
}

/**
 * Apply what the user says changed about one item. `read` is the one path's finding when it has
 * one (the Add box), else the AI reads the words here. With no AI, or an item the never-say rules
 * hide from it, nothing reads them: nothing changes and the answer says to use the card.
 */
export async function editKeeper(
  id: string,
  text: string,
  now = new Date(),
  read?: ReadChange
): Promise<EditResult> {
  const mem = await memory();
  const r = await mem.db.query<Keeper>(`select * from keepers where id = $1`, [id]);
  const k = r.rows[0];
  if (!k) return { ok: false, said: 'That item is gone.', undo: null };
  // Copied before the AI runs, so Undo restores the item. What a tool did outside Uuli stays.
  const copy = await copyBefore(mem.db, [{ table: 'keepers', where: 'id = $1', params: [id] }]);
  // Judged before anything reads them, so no tool acts on words the door keeps out. Not logged:
  // a Change keeps its words in the item's history only.
  const typed = await judge(YOU, { text });
  if (typed.action === 'drop') return { ok: false, held: typed.category ?? 'custom' };
  const access = await mem.getSetting<AccessChoice>('access');
  let change: Change | null = read
    ? {
        due: read.due ?? null,
        clearDue: false,
        title: read.title,
        commit: null,
        status: null,
        said: read.due ? `Due ${sayDay(read.due, now)}.` : read.title ? 'Renamed.' : 'Noted on it.'
      }
    : null;
  // An item the never-say rules hide is never sent to the AI: its buttons change it.
  const gate = access?.agent && !change ? await openGate('change') : null;
  if (access?.agent && gate && (await aiMaySee(k, gate))) {
    // An item titled with another person's words runs with tools off: their words must not steer
    // a tool. The AI is told why, or it may claim it did the request.
    const allowed = await toolsAllowed();
    const tools = allowed && titleIsUsersOwn(k);
    const about = `(${k.kind}${k.committed ? ', they are on it' : ''})${k.who ? `, from ${k.who}` : ''}`;
    // Their other open items, so they can say this one is the same thing as another (one path in:
    // a merge), each through the gate.
    const near = (
      await openItemsFor([{ text: `${k.title} ${text}`, conversation: k.conversation }], now)
    )
      .filter((o) => o.id !== k.id)
      .slice(0, 12);
    const others = (
      await gate.keep(near.map((o) => ({ text: o.title, handles: o.who ? [o.who] : [], o })))
    ).map((l) => l.o);
    const prompt: Part[] = [
      todayLine(now),
      daysAhead(now),
      // Any title the user did not type is fenced as someone else's words (and runs tools off).
      ...(k.title_by === 'you'
        ? [{ lines: [{ text: `The item: "${k.title}" ${about}`, whole: k.title }] }]
        : [{ lines: [`The item ${about}:`] }, { theirs: k.title }]),
      // What was asked is another person's words, and with tools on a message must not steer one.
      ...(k.detail && !tools ? ['What was asked:', { theirs: k.detail.slice(0, 400) }] : []),
      `Due now: ${k.due ? new Date(k.due).toString() : k.due_day ? `${k.due_day}, all day` : 'no date'}`,
      ...(others.length
        ? [
            'Their other open items:',
            ...others.flatMap((o, i): Part[] => [
              {
                lines: [
                  `#${i + 1}${o.who ? `, with ${o.who}` : ''}${o.due ? `, due ${o.due}` : ''}:`
                ]
              },
              o.mine ? { lines: [{ text: o.title, whole: o.title }] } : { theirs: o.title }
            ])
          ]
        : []),
      `What they say changed: "${text}"`
    ];
    const req = await gate.seal({
      // `callAi` adds the tools rule after this text when tools are on.
      system: [
        tools
          ? `${SYSTEM}\n\nIf they asked you to do something with a tool, do it first, then set the item's fields, and name what you did in said.`
          : allowed
            ? `${SYSTEM}\n\n${k.title_by === 'you' ? TOOLS_OFF_FOR_OWN_ITEM : TOOLS_OFF_FOR_ITEM}`
            : SYSTEM
      ],
      prompt
    });
    const r = await callAi<Answer>({
      ...req,
      agent: access.agent,
      schema: SCHEMA,
      tools,
      // Each tool asks once on a card; one yes covers this one change.
      permit: { scope: `change:${randomUUID()}`, chat: null, where: 'A change on your list' },
      ms: tools ? 240_000 : 60_000
    });
    if (r.ok) {
      const read = r.value.due ? readDue(r.value.due) : null;
      const same = typeof r.value.same === 'number' ? (others[r.value.same - 1]?.id ?? null) : null;
      change = { ...r.value, due: read === 'none' ? null : read, same };
    }
  }
  if (!change) return { ok: false, said: NO_AI_SAID, undo: null };
  // Change… rewords and moves: the item stays open and who agreed stays as it was, whatever was read
  // (docs/decisions/2026-12-07_chat-edits-the-list.md, "Buttons").
  change = { ...change, commit: null, status: null };

  const due: Due | null | undefined = change.clearDue ? null : (change.due ?? undefined);
  // The title as the AI gave it. It often gives the title back as it was: that is no rename, so
  // who wrote it stays.
  const title = change.title?.trim() || null;
  const renamed = title !== null && title !== k.title ? title : null;
  const same = change.same ?? null;
  // Who has it now, as the AI read it: written by the list's one writer below, inside this Undo.
  const holder = change.holder?.trim() || null;
  const nothing =
    due === undefined && !renamed && change.commit === null && !change.status && !same && !holder;
  const entry = `You told Uuli: "${text.slice(0, 200)}". ${change.said}`;
  // The AI's title and line pass the same door before storage. A tool may already have acted.
  const stored = await judge(YOU, { title: renamed, change: entry });
  if (stored.action === 'drop') return { ok: false, held: stored.category ?? 'custom' };
  await mem.db.query(
    `update keepers set
       due = case when $2 then $3::timestamptz else due end,
       due_day = case when $2 then $8::date else due_day end,
       title = coalesce($4, title),
       title_by = case when $4::text is null then title_by else 'ai' end,
       committed = coalesce($5, committed),
       status = coalesce($6, case when status = 'maybe-changed' and $2 then 'open' else status end),
       confidence = case when $2 then 'confirmed' else confidence end,
       ask_again = case when $2 then false else ask_again end,
       -- A new due or status is the user's word: the AI's Undo would put back what it replaced.
       ai_change = case when $2 or $6::text is not null then null else ai_change end,
       sorter = 'you',
       history = history || $7::jsonb
     where id = $1`,
    [
      id,
      due !== undefined,
      due && 'at' in due ? due.at : null,
      renamed,
      change.commit,
      change.status,
      JSON.stringify([{ at: now.toISOString(), change: entry }]),
      due && 'day' in due ? due.day : null
    ]
  );
  // The same change in the truth layer, bound to this item by its id: the user's words and each
  // field they set. Its Undo goes with the list's.
  const truth = nothing
    ? null
    : await itemChanged(
        id,
        text,
        {
          ...(due !== undefined ? { due } : {}),
          summary: renamed,
          committed: change.commit,
          status: change.status
        },
        now
      ).catch((e: unknown) => {
        console.error('uuli: could not keep a Change as claims', e);
        return null;
      });
  // Who has it now, through the one writer, inside this Change's Undo (the row copied above).
  if (holder)
    await applyChange(
      mem.db,
      { item: id, after: { holder }, because: text },
      { who: 'you', how: 'you said so with Change', now, undo: false }
    );
  // The same thing as another item: that one joins this one, inside the same Undo.
  const merged = same
    ? await (async () => {
        const more = await copyBefore(mem.db, [
          { table: 'keepers', where: 'id = $1', params: [same] }
        ]);
        for (const [table, rows] of more)
          for (const [rowId, row] of rows) {
            const into = copy.get(table) ?? new Map();
            into.set(rowId, row);
            copy.set(table, into);
          }
        return mergeInto(mem.db, id, same, now);
      })()
    : null;
  // A change that changed nothing has no Undo, though its words joined the history.
  return {
    ok: !nothing,
    said: change.said,
    undo: nothing ? null : await holdUndo(mem.db, copy, {}, [truth, merged])
  };
}
