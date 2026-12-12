// Every change the user makes to a list item or the day, and the one way it is saved: the line
// it says and the Undo the core holds for it. Home's rows (the Slipping mark, Done, I'll do it,
// New date, Ask me tomorrow), Your list's cards, Change, Remember and Your day's Discard all save
// here. Plain TypeScript, so a test drives each save without rendering the row.

import { isDay } from '@uuli/contract';
import { api, send, type MomentsToForget } from '#lib/api.ts';
import { runSave } from '#lib/ui/undo.ts';
import { heldLine, rememberThis, type SameAs } from './remember.ts';
import { act, dueInLine, tellChange, type WaveOff } from './types.ts';

/** Marks a row whose promise to someone is overdue and slipping. */
export const SLIPPING = 'Slipping';

/** The nudge's words. */
export const NUDGE = {
  newDate: 'New date',
  tomorrow: 'Ask me tomorrow',
  asked: 'Uuli will ask again tomorrow.',
  moved: (when: string) => `Moved to ${when}.`,
  cleared: 'Date cleared.'
};

/** A later message suggests an item is done: the question and its two answers. */
export const LOOKS_DONE = { ask: 'Looks done. Clear it?', yes: 'Yes, clear it', no: 'Not yet' };

/** The buttons under Uuli's one question once an item's date has passed. */
export const PASSED_WORDS = { yes: "Yes, it's done", no: 'Still to do' };

/** What Uuli says when an item is marked done: on Home's row and on Your list's card. */
export const DONE_LINE = 'Done. Nice.';

/** What Uuli says when the user takes on an ask with I'll do it. */
export const ON_IT_LINE = "You're on it.";

/** What each other change says once it is saved. */
export const SAVED_LINE = {
  reopened: 'Back on your list.',
  dismissed: 'Off your list.',
  uncommitted: 'Not yours to do any more.',
  unlinked: 'Your reply is no longer linked to this.',
  confirmed: 'Still on.',
  forgotten: 'Forgotten.',
  cleared: (n: number) => `Cleared ${n}. They are under "What's done" if you want one back.`,
  remembered: 'On your list.',
  told: 'Uuli will remember this.',
  added: "Added to You're on it.",
  already: 'That is already on your list.',
  waiting: 'Moved to Waiting on them.',
  mine: 'Yours again.',
  no: 'The answer is no. It stays until you tell them.',
  joined: 'One item now.',
  apart: 'Kept as two items.',
  yours: 'On your list.',
  muted: (from: string) => `Uuli will not list what comes from ${from}.`
};

/** The core's answer to one change: its Undo handle (null when nothing changed) and any line. */
export interface Saved {
  undo: string | null;
  line?: string;
  /** The thing was already on the list: nothing new was kept, and the line says so. */
  already?: true;
  /** The new item may be one already listed: the Add box offers Join. */
  same?: SameAs;
}

/** One change to an item or the day, and what the toast says once it is saved. */
export interface ItemSave {
  /** Sends the change. Throws when the core refuses it, as `act` does. */
  save: () => Promise<Saved>;
  line: string;
}

/** A change whose answer is only its Undo. */
const undoOf = (send: () => Promise<string | null>) => async (): Promise<Saved> => ({
  undo: await send()
});

/** A due the picker gave, in words for the line: a time, or a day typed with no time. */
const movedLine = (to: string | null) =>
  to ? NUDGE.moved(dueInLine(isDay(to) ? { day: to } : { at: to })) : NUDGE.cleared;

/**
 * What each save does. The core knows how to take each one back, so every Undo is the same:
 * `takeBack` with the handle the save answered.
 */
export const itemSaves = {
  done: (id: string): ItemSave => ({ save: undoOf(() => act(id, 'done')), line: DONE_LINE }),
  /** Not done, on a done card. */
  reopen: (id: string): ItemSave => ({
    save: undoOf(() => act(id, 'reopen')),
    line: SAVED_LINE.reopened
  }),
  /**
   * I'll do it: `due` is when the user said they will do it; "No date" (null) clears it, and left
   * out the due stays as it is, so the yes alone is saved before any date is picked.
   */
  commit: (id: string, due?: string | null): ItemSave => ({
    save: undoOf(() => act(id, 'commit', { due })),
    line: ON_IT_LINE
  }),
  /** "Yes, it's mine" on an item Uuli was not sure of. */
  yours: (id: string): ItemSave => ({
    save: undoOf(() => act(id, 'yours')),
    line: SAVED_LINE.yours
  }),
  uncommit: (id: string): ItemSave => ({
    save: undoOf(() => act(id, 'uncommit')),
    line: SAVED_LINE.uncommitted
  }),
  unlink: (id: string): ItemSave => ({
    save: undoOf(() => act(id, 'unlink')),
    line: SAVED_LINE.unlinked
  }),
  /** Not for me and Remove, with the reason the user picked from `WAVE_OFF`, if any. */
  dismiss: (id: string, reason?: WaveOff): ItemSave => ({
    save: undoOf(() => act(id, 'dismiss', { reason })),
    line: SAVED_LINE.dismissed
  }),
  /** Still on? Yes. */
  confirm: (id: string): ItemSave => ({
    save: undoOf(() => act(id, 'confirm')),
    line: SAVED_LINE.confirmed
  }),
  /** It moved: `to` is the time the user picked. */
  move: (id: string, to: string): ItemSave => ({
    save: undoOf(() => act(id, 'move', { due: to })),
    line: movedLine(to)
  }),
  /** Say no: the answer is no, and the ask stays until the user tells them. */
  no: (id: string): ItemSave => ({
    save: undoOf(() => act(id, 'no')),
    line: SAVED_LINE.no
  }),
  /** Waiting on them: the user waits on whoever the item is with. */
  wait: (id: string): ItemSave => ({
    save: undoOf(() => act(id, 'wait')),
    line: SAVED_LINE.waiting
  }),
  /** Back from Waiting on them: the user's to do again. */
  mine: (id: string): ItemSave => ({
    save: undoOf(() => act(id, 'mine')),
    line: SAVED_LINE.mine
  }),
  forget: (id: string): ItemSave => ({
    save: undoOf(() => act(id, 'forget')),
    line: SAVED_LINE.forgotten
  }),
  tomorrow: (id: string): ItemSave => ({
    save: undoOf(() => act(id, 'quiet')),
    line: NUDGE.asked
  }),
  /** New date, or a due chip: `to` is the time the user picked, null for No date. */
  newDate: (id: string, to: string | null): ItemSave => ({
    save: undoOf(() => act(id, 'due', { due: to })),
    line: movedLine(to)
  }),
  /** A section's Clear: `n` is how many it clears, as the server counts them. */
  clear: (action: 'clear-catchup' | 'clear-older', n: number): ItemSave => ({
    save: undoOf(() => act('all', action)),
    line: SAVED_LINE.cleared(n)
  }),
  /**
   * Change...: what the user says changed. Uuli's line is the answer's: what it changed, or why
   * the door kept the words out. Only a change that changed something has an Undo.
   */
  say: (id: string, text: string): ItemSave => ({
    save: async () => {
      const r = await tellChange(id, text);
      return 'held' in r ? { undo: null, line: heldLine(r.held) } : { undo: r.undo, line: r.said };
    },
    line: ''
  }),
  /**
   * Remember this, from a chat or Your list's box (`typed` true). The user's own chat line that is
   * no task is kept as something they told Uuli, and says so. A typed change to an item already
   * there changes it and says which. One the door
   * kept out, or that did not save, answers `rememberThis`'s line and no Undo: nothing was kept.
   */
  remember: (
    body: {
      text: string;
      app?: string;
      typed: boolean;
      context?: string;
      due?: string;
      kind?: 'note' | 'item';
    },
    onAdded?: (id: string) => void
  ): ItemSave => ({
    save: async () => {
      const r = await rememberThis(body, onAdded);
      if (!r.ok) return { undo: null, line: r.message };
      if (r.already) return { undo: null, line: SAVED_LINE.already, already: true };
      // "Same as …?" shows under the box with its Join, so the toast only says it was added.
      if (r.same) return { undo: r.undo, line: SAVED_LINE.added, same: r.same };
      if (r.changed) return { undo: r.undo, line: r.changed };
      return r.told ? { undo: r.undo, line: SAVED_LINE.told } : { undo: r.undo };
    },
    line:
      body.kind === 'note' ? SAVED_LINE.told : body.typed ? SAVED_LINE.added : SAVED_LINE.remembered
  }),
  /** "Same as …? Join" under the Add box: the item just added joins the one already listed. */
  join: (same: SameAs): ItemSave => ({
    save: async () => ({
      undo: (
        await send<{ ok: boolean; undo: string | null }>('/api/keepers', 'POST', {
          id: same.added,
          action: 'join',
          into: same.id
        })
      ).undo
    }),
    line: SAVED_LINE.joined
  }),
  /** Keep both, on a card the watcher asked "Same as …?" of: it is not asked again. */
  apart: (id: string): ItemSave => ({
    save: undoOf(() => act(id, 'apart')),
    line: SAVED_LINE.apart
  }),
  /** Your day's Discard: some lines, or an hour. */
  discard: (what: MomentsToForget): ItemSave => ({
    save: async () => ({ undo: (await api.discardMoments(what)).undo }),
    line: SAVED_LINE.forgotten
  })
};

/** Takes a saved change back. Throws when the core put nothing back, so the toast says so. */
async function takeBack(undo: string): Promise<void> {
  const r = await send<{ ok: boolean }>('/api/undo', 'POST', { undo });
  if (!r.ok) throw new Error('/api/undo: nothing was put back');
}

/**
 * Your list's add box: saves the line and answers what the box holds after: empty once kept, or
 * once Uuli said it is already on the list; the line as typed when it was not kept, so it can be
 * changed and sent again. Every press shows a line.
 */
export async function addFromBox(
  typed: string,
  view: SaveView,
  /** Shows "Same as …? Join" when the new item may be one already listed. */
  onSame?: (same: SameAs) => void,
  fields?: { context?: string; due?: string },
  onAdded?: (id: string) => void
): Promise<string> {
  const saved = await saveItem(
    itemSaves.remember({ text: typed, typed: true, ...fields }, onAdded),
    view
  );
  if (saved?.same) onSame?.(saved.same);
  return saved?.undo || saved?.already ? '' : typed;
}

/** Where a save shows itself. */
export interface SaveView {
  /** Reloads what the change moved. Runs only after the core confirmed it. */
  reload: () => void | Promise<void>;
  toast: (line: string, undo?: () => Promise<void>) => void;
  /** On while the save runs. The row's buttons that change the item wait for it. */
  busy?: (on: boolean) => void;
}

/**
 * Saves one change to an item or the day. Only a save the core confirmed reloads and shows its
 * line, with Undo when the core holds one; a refused one shows `runSave`'s line and changes
 * nothing. Busy goes off either way. The Undo throws when nothing went back, so the toast's
 * `runUndo` says it did not undo, and nothing reloads. Answers what the core saved, or null.
 */
export async function saveItem(change: ItemSave, view: SaveView): Promise<Saved | null> {
  view.busy?.(true);
  try {
    const saved = await runSave(change.save, (line) => view.toast(line));
    if (!saved) return null;
    await view.reload();
    const { undo, line } = saved.value;
    view.toast(
      line ?? change.line,
      undo
        ? async () => {
            await takeBack(undo);
            await view.reload();
          }
        : undefined
    );
    return saved.value;
  } finally {
    view.busy?.(false);
  }
}
