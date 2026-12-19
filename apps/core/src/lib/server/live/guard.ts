// While a work session's command runs, Uuli's own server answers only the pages the user had open
// before it started. A boxed run may reach this Mac's localhost (decision 3, 7 Dec 2026), and the
// box cannot leave out one port of it (measured: a deny of one localhost port never beats the allow
// of all of them), so the refusal is here: a command must never press Apply, change a setting, start
// a send or read a one-time code through Uuli's own pages. Each page holds a random cookie; one
// first given while a command ran is never honoured, so a command cannot fetch one and use it.
// docs/decisions/2026-12-07_uuli-writes-on-the-mac.md
import { createHash, randomBytes } from 'node:crypto';

export const PAGE_COOKIE = 'uuli_page';

/** Cookies by hash: when each was first given, and whether a command was running then. */
const given = new Map<string, { during: boolean }>();
let running = 0;
const previews = new Map<symbol, string>();

const keyOf = (v: string) => createHash('sha256').update(v).digest('hex');

/** Marks a boxed run as started; call the answer when it ends. */
export function boxRunning(previewFolder?: string): () => void {
  running++;
  const key = Symbol();
  if (previewFolder) previews.set(key, previewFolder);
  let ended = false;
  return () => {
    if (ended) return;
    ended = true;
    previews.delete(key);
    running = Math.max(0, running - 1);
  };
}

/** Whether a command runs now, for tests. */
export const commandsRunning = (folder?: string): number => {
  if (!folder) return running;
  // A preview in a different isolated checkout must not block unrelated cleanup.
  return (
    running -
    [...previews.values()].filter(
      (f) => f !== folder && !f.startsWith(folder + '/') && !folder.startsWith(f + '/')
    ).length
  );
};

/** What the guard needs of a request: its path, method and cookie jar, as SvelteKit gives them. */
export interface Guarded {
  url: URL;
  request: Request;
  cookies: {
    get(name: string): string | undefined;
    set(
      name: string,
      value: string,
      opts: { path: string; httpOnly: boolean; sameSite: 'strict'; secure: boolean }
    ): void;
  };
}

/**
 * Gives a page that has none its cookie, and while a command runs refuses every request to Uuli's
 * pages and API whose cookie was not given before a command ran. The local read and write tools
 * (`/mcp/local`) answer to their own turn token and are left to it. Null: go on.
 */
export function whileCommandsRun(event: Guarded): Response | null {
  const value = event.cookies.get(PAGE_COOKIE);
  const known = value ? given.get(keyOf(value)) : undefined;
  // Only a page's own load gets a cookie, so calls from tools and AI apps add nothing here.
  const page =
    event.request.method === 'GET' &&
    (event.request.headers.get('accept') ?? '').includes('text/html');
  if (!known && page) {
    const v = randomBytes(24).toString('base64url');
    given.set(keyOf(v), { during: running > 0 });
    event.cookies.set(PAGE_COOKIE, v, {
      path: '/',
      httpOnly: true,
      sameSite: 'strict',
      secure: false
    });
  }
  if (!running || event.url.pathname.startsWith('/mcp/local')) return null;
  if (known && !known.during) return null;
  return new Response(
    'Uuli is running a command for a chat. A request from that command is refused.',
    { status: 403 }
  );
}
