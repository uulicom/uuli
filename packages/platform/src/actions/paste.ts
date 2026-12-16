// Putting a draft into the app the user came from, on their click: bring that
// app to the front, paste, and put their clipboard back. Never presses Return
// (hard rule 4). On the Mac the core does it here, and it needs Accessibility.
// On Windows the desktop shell does it (apps/desktop/src-tauri/src/overlay/win32.rs):
// Windows lets only the program in front bring another window forward, and the
// core runs in the background, so the panel asks the shell instead.
import { os } from '../os.ts';
import { runAction } from './run.ts';
import { unavailable, type Unavailable } from './unavailable.ts';

/**
 * `no-app`: Uuli cannot name the app safely (Windows: no window was noted, or it closed).
 * `other-app`: the Mac's core refuses any app but the one the panel was opened over.
 * `closed`: the Mac's core found that app closed; it never launches one to paste into it.
 * `terminal`: the window or its focused control is a terminal. On the Mac the core puts the draft
 * on the clipboard instead; on Windows the shell presses no key.
 * `denied`: Accessibility is off (Windows: the app runs as administrator and Uuli does not).
 * Windows only, from the shell, and no key was pressed:
 * `not-a-text-box`: the window's focused control is not a text box the person can type in.
 * `clipboard-kept`: the clipboard holds something Uuli could not put back afterwards, so it was
 * left as it was.
 */
export type PasteResult =
  | 'pasted'
  | 'no-app'
  | 'other-app'
  | 'closed'
  | 'denied'
  | 'not-a-text-box'
  | 'terminal'
  | 'clipboard-kept'
  | 'failed';

// Finder launches can have no locale. Without one, pbcopy can read Node's
// UTF-8 bytes as Mac Roman, and pbpaste can hide the damage on readback.
export function macClipboardEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const utf8 = 'en_US.UTF-8';
  return { ...env, LANG: utf8, LC_CTYPE: utf8, LC_ALL: utf8 };
}

/** Pastes `text` into the app with bundle id `bundle`. */
export async function pasteInto(bundle: string, text: string): Promise<PasteResult | Unavailable> {
  const off = unavailable('panel-paste');
  if (off) return off;
  // Nothing on Windows calls this; were something to, it runs nothing.
  if (os === 'win32') return 'failed';
  // The id goes inside a script, so only the characters a bundle id has may pass.
  if (!/^[\w.-]+$/.test(bundle)) return 'no-app';
  const env = macClipboardEnv();
  const saved = await runAction('/usr/bin/pbpaste', [], { timeoutMs: 10_000, env });
  await runAction('/usr/bin/pbcopy', [], { timeoutMs: 10_000, input: text, env });
  const script = `
    tell application id "${bundle}" to activate
    delay 0.25
    tell application "System Events" to keystroke "v" using command down
  `;
  const r = await runAction('/usr/bin/osascript', ['-e', script], { timeoutMs: 8_000 });
  // Give the app a moment to read the clipboard, then put the user's own back.
  setTimeout(
    () => void runAction('/usr/bin/pbcopy', [], { timeoutMs: 10_000, input: saved.stdout, env }),
    1200
  );
  if (r.ok) return 'pasted';
  return /not allowed|1002|assistive/i.test(r.stderr) ? 'denied' : 'failed';
}
