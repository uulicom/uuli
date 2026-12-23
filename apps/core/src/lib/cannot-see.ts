// The one sentence for what Uuli cannot see, shown by the reveal, Settings and a chat's answer.
// No Svelte and no server code, so the pages and the server say the same words. It follows the
// Mail switch ("Read my mail", `DeepChoice.mail`), so Settings never lists Mail as read and says
// below it that Uuli does not read Mail (docs/decisions/2026-12-07_uuli-reads-mail-with-a-yes.md).
import type { Words } from './platform.ts';

/** What Uuli holds of the user's mail: whether the switch is on, and whether any is kept. */
export interface MailState {
  on: boolean;
  /** Mail read while the switch was on and not forgotten since. */
  kept?: boolean;
}

/**
 * Mail is the Mac's own app; other computers have no app by that name and no mail reader, so
 * they say "email" and never read it.
 */
export function cannotSee(w: Words, mail: MailState = { on: false }): string {
  if (w.system === 'Linux')
    return 'The Linux scan skips your mail, chat messages and calendars. Uuli can only use a connected service with the access you give it.';
  if (w.computer !== 'Mac') return 'Uuli does not read your email, and it cannot see your phone.';
  if (mail.on)
    return 'Uuli reads your mail in Apple Mail, not in other mail apps or on the web, and it cannot see your phone.';
  if (mail.kept)
    return 'Read my mail is off, so Uuli reads no new mail; it keeps what it read until you forget it. It cannot see your phone.';
  return 'Uuli does not read your Mail while Read my mail is off, and it cannot see your phone.';
}
