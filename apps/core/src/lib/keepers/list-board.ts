import { dayOf, daysBetween, dueDay, dueFrom, dueStart, monthWords } from '@uuli/contract';
import { canReady, owesReply } from '#lib/ready/lines.ts';
import type { ListPlaced } from './order-types.ts';
import { isWaiting, type KeeperView } from './types.ts';
import type { ListView } from './views.ts';

export const tabs = {
  mine: 'To Do',
  requests: 'Requests',
  waiting: 'Waiting',
  dates: 'Dates',
  history: 'Archive'
} as const;
export type Tab = keyof typeof tabs;
export const tabKeys = Object.keys(tabs) as Tab[];
export type Row = { k: KeeperView; p?: ListPlaced; home: Tab; group: string };
export const deadline = (k: KeeperView) => dueFrom(k.due, k.due_day);
export const checkIn = (k: KeeperView) =>
  k.waiting_on == null
    ? null
    : (k.history.findLast((h) => h.checkIn !== undefined)?.checkIn ?? null);
export const offer = (k: KeeperView) => {
  if (!['open', 'maybe-changed'].includes(k.status) || k.unsure) return '';
  if (canReady(k)) return owesReply(k) ? 'Draft a reply' : 'Get it ready';
  if (k.kind === 'remember' || k.kind === 'promise' || k.kind === 'ask' || k.kind === 'support')
    return 'Make a plan';
  return '';
};
// Keep proactive suggestions specific. A personal task can still ask for a plan in detail.
export const suggestion = (k: KeeperView) => (canReady(k) || k.about?.job ? offer(k) : '');
const time = (k: KeeperView) => {
  const d = deadline(k);
  return d ? dueStart(d).getTime() : Infinity;
};
export function board(view: ListView<KeeperView>, closed: KeeperView[], now: Date) {
  const rows: Record<Tab, Row[]> = { mine: [], requests: [], waiting: [], dates: [], history: [] };
  const { sections: s } = view;
  const today = dayOf(now);
  const groupFor = (k: KeeperView) => {
    const d = deadline(k);
    if (!d) return 'No date';
    const days = daysBetween(today, dueDay(d));
    return days < 0 ? 'Overdue' : days === 0 ? 'Today' : days <= 7 ? 'Next 7 days' : 'Later';
  };
  const calendar: Row[] = [];
  for (const section of [
    'on-it',
    'waiting',
    'unsure',
    'theirs',
    'dates',
    'catchup',
    'older',
    'scam'
  ] as const) {
    for (const { k, p } of s[section]) {
      const home: Tab =
        section === 'dates' || (section === 'catchup' && k.kind === 'plan')
          ? 'dates'
          : section === 'theirs'
            ? 'waiting'
            : section === 'on-it' || (section === 'catchup' && !isWaiting(k))
              ? 'mine'
              : 'requests';
      const group =
        section === 'scam'
          ? 'Possible scams'
          : section === 'unsure'
            ? 'Is this yours?'
            : section === 'older'
              ? 'Older requests'
              : section === 'catchup'
                ? 'Before Uuli started'
                : home === 'mine'
                  ? groupFor(k)
                  : home === 'waiting'
                    ? 'Waiting on someone'
                    : 'Needs your answer';
      const row = { k, p, home, group };
      if (home !== 'dates') rows[home].push(row);
      if (home === 'dates' || (deadline(k) && section !== 'scam' && section !== 'unsure'))
        calendar.push(row);
    }
  }
  const priority = ['Overdue', 'Today', 'Next 7 days', 'Later', 'No date', 'Before Uuli started'];
  rows.mine.sort(
    (a, b) => priority.indexOf(a.group) - priority.indexOf(b.group) || time(a.k) - time(b.k)
  );
  const follow = (k: KeeperView) => {
    const d = checkIn(k);
    return d ? dueStart(d).getTime() : Infinity;
  };
  rows.waiting.sort((a, b) => follow(a.k) - follow(b.k));
  for (const row of calendar.sort((a, b) => time(a.k) - time(b.k))) {
    const d = deadline(row.k);
    const group =
      row.home === 'dates' && row.k.ask_again
        ? 'Still on?'
        : d
          ? monthWords(dueStart(d))
          : 'No date yet';
    rows.dates.push({ ...row, group });
  }
  for (const k of closed)
    rows.history.push({
      k,
      home: 'history',
      group: k.status === 'dismissed' ? 'Not Doing' : k.status === 'past' ? 'Past' : 'Completed'
    });
  return rows;
}

export function matching(
  rows: Record<Tab, Row[]>,
  tab: Tab,
  query: string,
  help: boolean,
  canHelp: (k: KeeperView) => boolean
) {
  const term = query.trim().toLowerCase();
  const source = term
    ? tabKeys.flatMap((key) =>
        rows[key].filter((row) => row.home === key).map((row) => ({ ...row, group: tabs[key] }))
      )
    : rows[tab];
  return source.filter(
    ({ k }) =>
      (!help || canHelp(k)) &&
      (!term ||
        [k.title, k.who, k.app, k.detail, k.waiting_on, k.reply].some((v) =>
          v?.toLowerCase().includes(term)
        ))
  );
}

export const taskTabs = ['requests', 'mine', 'history'] as const;
export const filters = ['All', 'In progress', 'Waiting', 'Scheduled'] as const;
export type TaskFilter = (typeof filters)[number];
export type TaskFlags = { priority: number; started: boolean };
export type TaskIndex = Record<string, TaskFlags>;

// Base the first task invitation on the whole board. An empty search still needs its controls.
export function taskOverview(
  rows: Record<Tab, Row[]>,
  view: { tab: Tab; filter: TaskFilter; query: string; help: boolean; changes: number }
) {
  const counts = {
    mine:
      rows.mine.length + rows.waiting.length + rows.dates.filter((r) => r.home === 'dates').length,
    requests: rows.requests.length,
    history: view.changes
  };
  const firstTask =
    view.tab === 'mine' &&
    view.filter === 'All' &&
    !view.query &&
    !view.help &&
    !counts.mine &&
    !counts.requests &&
    !counts.history &&
    !rows.history.length;
  return { counts, firstTask };
}

// Waiting and scheduled are views of the same commitments. A due date alone never accepts an ask.
export function toDo(rows: Record<Tab, Row[]>, flags: TaskIndex, filter: TaskFilter = 'All') {
  const priority = (r: Row) => flags[r.k.id]?.priority ?? 0;
  const active = (r: Row) => r.home === 'mine' && !!flags[r.k.id]?.started;
  const when = (r: Row) => {
    const check = checkIn(r.k);
    return Math.min(time(r.k), check ? dueStart(check).getTime() : Infinity);
  };
  return [...rows.mine, ...rows.waiting, ...rows.dates.filter((r) => r.home === 'dates')]
    .filter(
      (r) =>
        filter === 'All' ||
        (filter === 'In progress'
          ? active(r)
          : filter === 'Waiting'
            ? r.home === 'waiting'
            : isFinite(when(r)))
    )
    .sort((a, b) =>
      filter === 'Scheduled'
        ? when(a) - when(b)
        : priority(b) - priority(a) || Number(active(b)) - Number(active(a))
    )
    .map((r) => ({
      ...r,
      group:
        filter === 'Scheduled'
          ? 'By date'
          : priority(r) > 0
            ? 'High priority'
            : priority(r) < 0
              ? 'Low priority'
              : active(r)
                ? 'In progress'
                : r.home === 'waiting'
                  ? 'Waiting'
                  : r.home === 'dates'
                    ? 'Plans'
                    : 'Up next'
    }));
}
