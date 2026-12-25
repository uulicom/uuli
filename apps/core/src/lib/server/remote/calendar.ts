// Only an addition, with its complete plan still attached to the original chat line.
// Edits, deletions and ambiguous cards have a status but no mobile decision.
import { createHash } from 'node:crypto';
import { memory } from '@uuli/memory';
import { dateWords, messageTime, type AccessChoice } from '@uuli/contract';
import type { Permit } from '@uuli/remote-protocol';
import {
  calendarChanges,
  calendarChangesOn,
  type CalendarChange,
  type CalendarCard
} from '../live/calendar.ts';
import { liveTools } from '../live/turn.ts';

function date(at: string) {
  const instant = new Date(at);
  return instant.getSeconds() ? messageTime(instant) : dateWords(instant);
}

function addition(change: CalendarChange) {
  const { plan, chat, line } = change;
  if (
    change.state !== 'waiting' ||
    change.source !== 'add_event' ||
    plan.op !== 'add' ||
    !chat ||
    !line
  )
    return;
  const event = plan.event;
  if (!event.calendar || !event.title || !(Date.parse(event.end) > Date.parse(event.start))) return;
  if (
    Object.keys(event).some(
      (field) => !['calendar', 'title', 'start', 'end', 'allDay', 'notes'].includes(field)
    )
  )
    return;
  if (new Date(event.start).getMilliseconds() || new Date(event.end).getMilliseconds()) return;
  const detail = [
    'Calendar: ' + JSON.stringify(event.calendar),
    'Event: ' + JSON.stringify(event.title),
    event.allDay ? 'All day (end excluded)' : 'Timed event',
    'Time zone: ' + Intl.DateTimeFormat().resolvedOptions().timeZone,
    'Starts: ' + date(event.start),
    'Ends: ' + date(event.end),
    ...(event.notes ? ['Notes: ' + JSON.stringify(event.notes)] : [])
  ].join('\n');
  // A phone must show the entire plan, including the destination and notes.
  if (Buffer.byteLength(detail) > 8000 || /[\u202a-\u202e\u2066-\u2069]/u.test(detail)) return;
  const title = 'Add this event?';
  const approvalId = createHash('sha256')
    .update(JSON.stringify([change, title, detail]))
    .digest('base64url');
  const permit: Permit = { chatId: chat, title, detail, approvalId };
  return { line, permit, id: change.id, card: change.card };
}

function status(change: CalendarChange) {
  if (change.state !== 'waiting' || !change.line || !change.chat) return;
  const permit: Permit = {
    chatId: change.chat,
    review: 'desktop',
    approvalId: createHash('sha256')
      .update('calendar-review:' + change.id)
      .digest('base64url'),
    title: 'A calendar change needs review',
    detail: 'Open this chat in Uuli on your computer to see the complete change.'
  };
  return { line: change.line, permit, id: change.id, card: change.card };
}

export async function calendarOffers(id?: string, extended = false) {
  const candidates = calendarChanges()
    .filter((change) => !id || change.id === id)
    .slice(-100)
    .map((change) => {
      const item = addition(change) ?? (extended ? status(change) : undefined);
      return item && { ...item, source: change.source };
    })
    .filter((item) => !!item);
  if (!candidates.length) return [];
  const mem = await memory();
  const access = await mem.getSetting<AccessChoice>('access');
  if (access?.privateMode || !calendarChangesOn(access) || !liveTools(access)?.calendar) return [];
  const { rows } = await mem.db.query<{
    id: string;
    chat_id: string;
    noted: CalendarCard[] | null;
  }>("select id,chat_id,noted from chat_messages where role='you' and id=any($1::text[])", [
    candidates.map(({ line }) => line)
  ]);
  return candidates.filter(({ line, permit, id, card, source }) =>
    rows.some(
      (row) =>
        row.id === line &&
        row.chat_id === permit.chatId &&
        row.noted?.some(
          (item) =>
            item.waiting && item.calendar === id && item.tool === source && item.text === card
        )
    )
  );
}

export function matches(change: CalendarChange, approvalId: string) {
  return addition(change)?.permit.approvalId === approvalId;
}
