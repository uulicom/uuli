// Sending a message the user approved (docs/decisions/2026-11-25_ready-to-send.md): one text to one person in Messages, on
// the Mac, only after the user approved that exact action in Uuli. Messages must already be
// running: Uuli never launches or brings an app forward to send (hard rule 4). The text and the
// handle go to the script as arguments, never inside it, so nothing in them can change the script.
// A `--` comes before them: without it osascript read an argument that starts with `-e` as more
// script, so a handle like `-e--@a.b` and a text starting `-e` ran as AppleScript (2026-12-10).
import { os } from '../os.ts';
import { run } from '../exec.ts';
import { runAction } from './run.ts';
import { unavailable, type Unavailable } from './unavailable.ts';

/**
 * `sent`: Messages took it. `not-running`: Messages is not open, so nothing was sent.
 * `bad-handle`: not a phone number or an email address. `denied`: macOS refused Uuli's request to
 * control Messages (Automation). `failed`: Messages refused it for another reason.
 */
export type SendResult = 'sent' | 'not-running' | 'bad-handle' | 'denied' | 'failed';

const SCRIPT = `on run argv
  set theHandle to item 1 of argv
  set theText to item 2 of argv
  tell application "Messages"
    set theService to 1st account whose service type = iMessage
    send theText to participant theHandle of theService
  end tell
end run`;

/** A phone number or an email address, as Messages keeps a one-to-one chat's handle. */
export function isMessageHandle(h: string): boolean {
  if (h.startsWith('-')) return false;
  return /^\+?[\d\s().-]{6,20}$/.test(h) || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(h);
}

/** osascript's arguments for one send: the script, then `--`, then the handle and the text as data. */
export function _sendArgs(handle: string, text: string): string[] {
  return ['-e', SCRIPT, '--', handle, text];
}

/** Sends `text` to `handle` in Messages, only when Messages is already running. */
export async function sendMessage(handle: string, text: string): Promise<SendResult | Unavailable> {
  const off = unavailable('send-message');
  if (off) return off;
  if (os !== 'darwin') return 'failed';
  if (!isMessageHandle(handle)) return 'bad-handle';
  const running = await run('/usr/bin/pgrep', ['-xq', 'Messages'], { timeoutMs: 5_000 });
  if (!running.ok) return 'not-running';
  const r = await runAction('/usr/bin/osascript', _sendArgs(handle, text), {
    timeoutMs: 20_000
  });
  if (r.ok) return 'sent';
  return /not allowed|-1743|not authori[sz]ed/i.test(r.stderr) ? 'denied' : 'failed';
}
