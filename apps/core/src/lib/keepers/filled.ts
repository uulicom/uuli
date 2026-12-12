// Home's one filled button, decided in one place. The sidebar's Breather is in view on Home, so
// its buttons count. Plain TypeScript, so a node test drives the rule the page reads.

/** The pickers a row on Home can open: When (I'll do it), New date, Change (Tell Uuli), It moved. */
export const PICKERS = ['when', 'new-date', 'change', 'moved'] as const;
export type PickerKind = (typeof PICKERS)[number];

/** The one picker open on Home, by the row it belongs to (the item's id) and its kind. */
export interface OpenPicker {
  row: string;
  kind: PickerKind;
}

/** Which picker is open on this row, if any. */
export const openAt = (open: OpenPicker | null, row: string): PickerKind | null =>
  open?.row === row ? open.kind : null;

/**
 * The one change rule for what is open on Home: opening closes whatever was open on any row;
 * closing (`kind` null) closes this row's only, so a late close never shuts another row's.
 */
export function pickAt(
  open: OpenPicker | null,
  row: string,
  kind: PickerKind | null
): OpenPicker | null {
  if (kind) return { row, kind };
  return open?.row === row ? null : open;
}

/** Whether Uuli is noting the day, on a breather, or not noting it. */
export type Noting = 'on' | 'paused' | 'off';

/** The Breather's state from the watch view; no view yet reads as off. */
export const notingOf = (v: { on: boolean; paused: boolean } | null): Noting =>
  !v || !v.on ? 'off' : v.paused ? 'paused' : 'on';

/** What Home holds that decides its filled button. */
export interface HomePage {
  open: OpenPicker | null;
  /** The first thing in Now has a button of its own: Done, or I'll do it on an ask. */
  lead: boolean;
  /** A reply is ready for the first thing in Now, with its Send or Copy. */
  draft: boolean;
  noting: Noting;
  /** One of Uuli's ideas is showing, with its Start. */
  idea?: boolean;
  /** The first thing in Now is past its due: it keeps the button from an idea. */
  overdue?: boolean;
}

/**
 * Who holds the filled button: an open picker, I'm back, a ready reply, the lead, the idea showing,
 * or Start.
 */
export type HomeButton = 'picker' | 'back' | 'ready' | 'lead' | 'idea' | 'start';

/**
 * Home's one filled button, or none: what the person is doing first (an open picker, a breather),
 * then what the page offers (a ready reply, an overdue lead, the idea showing, the lead). Start only
 * when the page offers nothing. docs/decisions/2026-12-10_home-leads-with-one-idea.md
 */
export function filledButton(p: HomePage): HomeButton | null {
  if (p.open) return 'picker';
  if (p.noting === 'paused') return 'back';
  if (p.draft) return 'ready';
  if (p.lead && p.overdue) return 'lead';
  if (p.idea) return 'idea';
  if (p.lead) return 'lead';
  if (p.noting === 'off') return 'start';
  return null;
}
