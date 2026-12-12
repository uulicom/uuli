// The start screen's greeting plays once per app session. This flag, in the window's session
// storage, says it has played. No Svelte and no server code: session storage is touched only
// when `markGreeted`, `isGreeted` or `clearGreeted` runs.

/** The flag's key in the window's session storage. */
export const GREETED_KEY = 'uuli-greeted';

/** The flag's value once the greeting counts as played. */
const PLAYED = '1';

/** Mark the greeting played for this app session. */
export function markGreeted(): void {
  try {
    sessionStorage.setItem(GREETED_KEY, PLAYED);
  } catch {
    // No session storage: the greeting may play again.
  }
}

/** Whether the greeting counts as played this app session. */
export function isGreeted(): boolean {
  try {
    return sessionStorage.getItem(GREETED_KEY) === PLAYED;
  } catch {
    // No session storage: the greeting plays.
    return false;
  }
}

/** Forget that the greeting played, so it plays again: the landing's fresh start. */
export function clearGreeted(): void {
  try {
    sessionStorage.removeItem(GREETED_KEY);
  } catch {
    // No session storage: the greeting plays anyway.
  }
}
