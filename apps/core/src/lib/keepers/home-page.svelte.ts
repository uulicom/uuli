// Home's page state, lent while Home shows to parts outside its props: the sidebar's Breather (no
// context reaches it), and Tell's box and a ready reply, whose cards other pages use too.
// Elsewhere nothing is lent, every answer is null or false, and each part keeps its own state.
import { filledButton, openAt, type HomeButton, type HomePage, type PickerKind } from './filled.ts';

interface Lent {
  page: () => HomePage;
  pick: (row: string, kind: PickerKind | null) => void;
  /** The item whose ready reply holds the page's filled button when a reply does, or null. */
  draftFor: () => string | null;
}

let lent = $state.raw<Lent | null>(null);

/** Home lends its state while it shows. Answers the take-back, for Home's unmount. */
export function lendHome(l: Lent): () => void {
  lent = l;
  return () => {
    if (lent === l) lent = null;
  };
}

/**
 * Whether `b` is Home's one filled button; null while Home is not showing. A ready reply names its
 * item, so only the one reply that holds the button fills, however many rows have one.
 */
export const filledOnHome = (b: HomeButton, item?: string): boolean | null => {
  if (!lent) return null;
  if (filledButton(lent.page()) !== b) return false;
  return b !== 'ready' || item === undefined || lent.draftFor() === item;
};

/** Whether Home is showing, so a part reads the page's open picker rather than its own. */
export const onHome = (): boolean => lent !== null;

/** Which picker is open on this row of Home; null when none is, or Home is not showing. */
export const openOnHome = (row: string): PickerKind | null =>
  lent ? openAt(lent.page().open, row) : null;

/** Opens or closes a picker on Home through the page's one change rule. False when Home is not showing. */
export function pickOnHome(row: string, kind: PickerKind | null): boolean {
  if (!lent) return false;
  lent.pick(row, kind);
  return true;
}
