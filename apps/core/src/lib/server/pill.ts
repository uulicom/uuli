// The pill over other apps: an ask about the window in front, with one look at it.
// docs/decisions/2026-12-11_the-pill-sees-the-window-when-you-ask.md
//
// A look is two steps, so the pill can show what it saw before anything is sent: `pillLook` takes
// the picture and reads it on this Mac; `pillAsk` sends it with the question, through the panel's
// own prompt and gate (`overlay.ts`), and removes it. The switch "Let Uuli see the window when you
// ask" is checked at both steps.
import type { AccessChoice } from '@uuli/contract';
import { namesSecret } from '@uuli/funnel';
import { memory } from '@uuli/memory';
import type { Box, Shot } from '#lib/screen/geometry.ts';
import { overlayAsk, type OverlayContext } from './overlay.ts';
import {
  claimLook,
  dropLook,
  endLook,
  takeLook,
  type Look,
  type NoLook,
  type OnScreen
} from './screen/look.ts';

/** What the shell saw, with the process to take the window's picture of. */
export interface PillContext extends OverlayContext {
  pid?: number;
}

/** A look as the pill's page holds it: where it is on the screen, never its words or its file. */
export interface PillLook extends Shot {
  id: string;
  /** How many lines of words Uuli read in it. */
  lines: number;
}

/** The most looks one ask may carry. */
export const MOST_LOOKS = 3;

/**
 * Apps whose windows hold other secrets than the ones on screen: Uuli takes no picture of them,
 * whatever is showing, as the app in front or as a window inside a region. The secrets check
 * still covers a password in any other window.
 */
const NEVER_LOOK = [
  /^com\.apple\.keychainaccess$/i,
  /^com\.apple\.Passwords$/i,
  /^com\.1password\./i,
  /^com\.agilebits\./i,
  /^com\.bitwarden\./i,
  /^com\.lastpass\./i,
  /^com\.dashlane\./i,
  /^org\.keepassxc\./i,
  /^com\.apple\.systempreferences$/i
];

export const neverLooksAt = (bundle: string | undefined): boolean =>
  !!bundle && NEVER_LOOK.some((p) => p.test(bundle));

/**
 * Whether an app is never pictured: one on the list above, or one the secrets check names by its
 * name or bundle id ("Passwords"), the same check that holds a line (`packages/funnel`).
 */
export const neverPictured = (app: Partial<OnScreen>): boolean =>
  neverLooksAt(app.bundle) || [app.bundle, app.app].some((name) => !!name && namesSecret(name));

const WHY: Record<Exclude<NoLook, 'blocked'>, string> = {
  denied:
    'macOS has not let Uuli see the screen yet. Open System Settings, Privacy & Security, Screen & System Audio Recording, turn on Uuli, then ask again.',
  'no-window': 'Uuli could not find a window of that app on this screen.',
  unavailable: 'Uuli cannot look at the screen on this computer.',
  failed: 'Uuli could not take that picture. Try again.'
};

export const NO_PASSWORD_APPS =
  'Uuli never takes a picture of a password app or of System Settings. Select the text you want help with instead.';

/** Said when a region the user marked has such an app's window in it, in front or behind. */
export const REGION_HAS_PASSWORD_APP =
  'A password app or System Settings has a window in that part of the screen, so Uuli took no picture. Close or move that window, then mark the region again.';

/** Whether the switch is on, and whether the user was ever asked. */
export async function pillSees(): Promise<{ on: boolean; asked: boolean }> {
  const access = await (await memory()).getSetting<AccessChoice>('access');
  return { on: access?.pillSees === true, asked: access?.pillSees !== undefined };
}

/** Shown when the pill is asked to look before the first run's access screen was answered. */
export const SET_UP_FIRST = 'Finish setting up Uuli in its window first, then ask again.';

/** Whether the first run's access screen was answered: only then is there a choice to add to. */
async function setUp(): Promise<boolean> {
  return !!(await (await memory()).getSetting<AccessChoice>('access'))?.sources;
}

/** Saves the switch. Before setup nothing is saved: a lone switch is not an access choice. */
export async function setPillSees(on: boolean): Promise<boolean> {
  if (!(await setUp())) return false;
  await (await memory()).mergeSetting('access', { pillSees: on });
  return true;
}

const asPillLook = (look: Look): PillLook => ({
  id: look.id,
  kind: look.kind,
  origin: look.origin,
  size: look.size,
  pixels: look.pixels,
  lines: look.lines.length
});

/**
 * Takes one look: the front window of the app the pill was over, or the region the user marked.
 * `need: 'switch'` when the user has not said yes to looking yet; nothing is taken then.
 */
export async function pillLook(
  ctx: PillContext,
  rect?: Box
): Promise<{ look: PillLook } | { need: 'switch' } | { error: string }> {
  if (!(await setUp())) return { error: SET_UP_FIRST };
  if (!(await pillSees()).on) return { need: 'switch' };
  // Over such an app the pill looks at nothing. A region may also hold another app's window:
  // `takeLook` judges every app with a window in the look's place.
  if (neverPictured({ bundle: ctx.bundle, app: ctx.app })) return { error: NO_PASSWORD_APPS };
  if (!rect && !ctx.pid) return { error: WHY['no-window'] };
  const got = await takeLook(rect ? { rect } : { pid: ctx.pid as number }, neverPictured);
  if (got === 'blocked') return { error: rect ? REGION_HAS_PASSWORD_APP : NO_PASSWORD_APPS };
  if (typeof got === 'string') return { error: WHY[got] };
  return { look: asPillLook(got) };
}

/** An ask from the pill, with the looks it took. Each look is used once and removed. */
export async function pillAsk(
  mode: 'draft' | 'explain' | 'ask',
  ctx: PillContext,
  instruction: string | undefined,
  lookIds: string[]
): Promise<Awaited<ReturnType<typeof overlayAsk>>> {
  const ids = lookIds.slice(0, MOST_LOOKS);
  // Each look is the ask's from here: off its five-minute timer, and removed when the ask ends.
  const looks = ids.flatMap((id) => claimLook(id) ?? []);
  try {
    if (looks.length !== ids.length)
      return { error: 'That picture is gone: Uuli keeps one only a few minutes. Ask again.' };
    // The switch may have been turned off since the look was taken.
    if (looks.length && !(await pillSees()).on)
      return { error: 'Looking at the window is off. Turn it on in the pill, then ask again.' };
    const { pid: _pid, ...context } = ctx;
    return await overlayAsk(mode, context, instruction, looks);
  } finally {
    for (const look of looks) endLook(look);
    for (const id of lookIds) dropLook(id);
  }
}
