// The panel's "Put it in": who pastes, and what the person reads afterwards. On the Mac the core
// pastes (`insertInto` in lib/server/overlay.ts). On Windows the desktop shell does
// (apps/desktop/src-tauri/src/overlay/win32.rs): Windows lets only the program in front bring
// another window forward, and at the click that is the shell, which owns the panel's window.
import type { Os, PasteResult, Unavailable } from '@uuli/platform';

/** What "Put it in" answers: how the paste went, or why it does not work on this system. */
export type PasteAnswer = PasteResult | Unavailable;

/** The draft and the app it goes into (on the Mac its bundle id). */
export interface Draft {
  bundle: string;
  text: string;
}

// A record, so adding a result to `PasteResult` fails the type check until it is named here.
const RESULTS: Record<PasteResult, true> = {
  pasted: true,
  'no-app': true,
  'other-app': true,
  closed: true,
  denied: true,
  'not-a-text-box': true,
  terminal: true,
  'clipboard-kept': true,
  failed: true
};

export function isPasteResult(value: unknown): value is PasteResult {
  return typeof value === 'string' && Object.hasOwn(RESULTS, value);
}

/** The part of Tauri's page bridge the panel uses. */
export interface Shell {
  invoke(command: string, args: Record<string, unknown>): Promise<unknown>;
}

/** Tauri's bridge, present when the page runs in the shell's window. */
function tauri(): Shell | undefined {
  return (globalThis as { __TAURI_INTERNALS__?: Shell }).__TAURI_INTERNALS__;
}

/** Windows: asks the shell to paste. Outside the shell's window there is no one to ask. */
export async function pasteThroughShell(text: string, shell = tauri()): Promise<PasteResult> {
  if (!shell) return 'failed';
  const got = await shell.invoke('paste_draft', { text }).catch((e: unknown) => {
    console.error('The shell could not paste', e);
    return 'failed';
  });
  return isPasteResult(got) ? got : 'failed';
}

/** The Mac (and any system without the shell's paste): asks the core, `/api/overlay`'s insert. */
export async function pasteThroughCore({ bundle, text }: Draft): Promise<PasteAnswer> {
  const r = await fetch('/api/overlay', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'insert', bundle, text })
  }).catch(() => null);
  const j = (await r?.json().catch(() => null)) as { answer?: unknown } | null;
  const answer = j?.answer;
  if (isPasteResult(answer)) return answer;
  const off = answer as Partial<Unavailable> | undefined;
  return off?.unavailable === true && typeof off.reason === 'string'
    ? { unavailable: true, reason: off.reason }
    : 'failed';
}

type Miss = Exclude<PasteResult, 'pasted'>;

// Only the shell on Windows answers these; the Mac's record names them so every result has words.
const TERMINAL =
  'Uuli never puts a draft into a terminal, which would run it. Press Copy, then paste it there yourself.';
const CLIPBOARD_KEPT =
  'Your clipboard holds something Uuli could not put back afterwards, so it left it alone. Press Copy, then paste it there yourself.';

// The Mac's sentences are the ones the core gave before Windows could paste.
const ON_THE_MAC: Record<Miss, string> = {
  'no-app': 'Uuli does not know which app to go back to.',
  'other-app': 'Uuli only puts a draft into the app you opened the panel over.',
  closed: 'That app is closed. The draft is on your clipboard.',
  denied:
    'Uuli needs Accessibility to type for you: System Settings, Privacy & Security, Accessibility.',
  'not-a-text-box':
    'Uuli puts a draft only into a text box you can type in, never into a terminal. Press Copy, then paste it there yourself.',
  // The core put the draft on the clipboard instead of pasting it.
  terminal: 'Copied. Paste it yourself: Uuli never pastes into a terminal.',
  'clipboard-kept': CLIPBOARD_KEPT,
  failed: 'Uuli could not paste into that app. The draft is on your clipboard; press Command V.'
};

// On Windows the shell puts the person's clipboard back whatever happened, or never writes it,
// so the draft is not on it: they press Copy.
const ON_WINDOWS: Record<Miss, string> = {
  'no-app': 'Uuli does not know which window to go back to. Press Copy, then paste it there.',
  'other-app':
    'Uuli only puts a draft into the window you opened the panel over. Press Copy, then paste it there.',
  closed: 'That window is closed. Press Copy, then paste it there.',
  denied:
    'That app runs as administrator, so Windows does not let Uuli paste into it. Press Copy, then paste it there.',
  'not-a-text-box':
    'Uuli puts a draft only into a text box you can type in. Press Copy, then paste it there yourself.',
  terminal: TERMINAL,
  'clipboard-kept': CLIPBOARD_KEPT,
  failed: 'Uuli could not paste into that app. Press Copy, then press Ctrl+V in the app.'
};

/** What the person reads after "Put it in", and whether it went well. */
export function pasteNote(answer: PasteAnswer, os: Os, app: string): { ok: boolean; note: string } {
  if (typeof answer !== 'string') return { ok: false, note: answer.reason };
  if (answer === 'pasted') {
    return { ok: true, note: `In ${app}'s text box. Read it, then send it yourself.` };
  }
  return { ok: false, note: (os === 'win32' ? ON_WINDOWS : ON_THE_MAC)[answer] };
}
