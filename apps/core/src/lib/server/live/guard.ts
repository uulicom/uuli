// While a work session's command runs, Uuli's own server answers only the pages the user had open
// before it started. A boxed run may reach this Mac's localhost (decision 3, 7 Dec 2026), and the
// box cannot leave out one port of it (measured: a deny of one localhost port never beats the allow
// of all of them), so the refusal is here: a command must never press Apply, change a setting, start
// a send or read a one-time code through Uuli's own pages. Each page holds a random cookie; one
// first given while a command ran is never honoured, so a command cannot fetch one and use it.
// docs/decisions/2026-12-07_uuli-writes-on-the-mac.md
import { inside } from './scope.ts';
import { createHash, randomBytes } from 'node:crypto';

export const PAGE_COOKIE = 'uuli_page';

// Vite reloads the hooks without reopening the window. Keep both the page grants
// and the active runs together for the life of this server process.
type GuardState = {
  given: Set<string>;
  running: number;
  previews: Map<symbol, string>;
  developerPreviews?: Map<symbol, string>;
};
const held = globalThis as typeof globalThis & { uuliCommandGuard?: GuardState };
const guard: GuardState = (held.uuliCommandGuard ??= {
  given: new Set<string>(),
  running: 0,
  previews: new Map<symbol, string>()
});
const { given, previews } = guard;
const developerPreviews = (guard.developerPreviews ??= new Map<symbol, string>());

const keyOf = (v: string) => createHash('sha256').update(v).digest('hex');

// A verified shell sign-in can restore its page even after WebKit lost session cookies.
export function restoreDevPage(url: URL, response: Response) {
  if (url.pathname !== '/sign-in' || response.status !== 303 || !guard.running) return;
  const name = PAGE_COOKIE + '_' + (url.port || '80');
  const value = randomBytes(24).toString('base64url');
  given.add(keyOf(name + ':' + value));
  response.headers.append('set-cookie', name + '=' + value + '; Path=/; HttpOnly; SameSite=Strict');
}

/** Marks a boxed run as started; call the answer when it ends. */
export function boxRunning(previewFolder?: string, developer = false): () => void {
  const key = Symbol();
  if (previewFolder && developer) {
    // Still hold the checkout for cleanup without blocking new signed-in tabs.
    developerPreviews.set(key, previewFolder);
    return () => {
      developerPreviews.delete(key);
    };
  }
  guard.running++;
  if (previewFolder) previews.set(key, previewFolder);
  let ended = false;
  return () => {
    if (ended) return;
    ended = true;
    previews.delete(key);
    guard.running = Math.max(0, guard.running - 1);
  };
}

/** Whether a command runs now, for tests. */
export const commandsRunning = (folder?: string): number => {
  if (!folder) return guard.running;
  // A preview in a different isolated checkout must not block unrelated cleanup.
  return (
    guard.running +
    developerPreviews.size -
    [...previews.values(), ...developerPreviews.values()].filter(
      (f) => !inside(folder, f) && !inside(f, folder)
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
  // Dev and production can share a cookie jar. A visit to one must not
  // replace the other window's proof that it opened before the command.
  const name = PAGE_COOKIE + '_' + (event.url.port || '80');
  const value = event.cookies.get(name);
  const proof = (v: string) => keyOf(name + ':' + v);
  const known = !!value && given.has(proof(value));
  // Only a page's own load gets a cookie, so calls from tools and AI apps add nothing here.
  const page =
    event.request.method === 'GET' &&
    (event.request.headers.get('accept') ?? '').includes('text/html');
  if (!known && page) {
    const v = randomBytes(24).toString('base64url');
    if (!guard.running) given.add(proof(v));
    event.cookies.set(name, v, {
      path: '/',
      httpOnly: true,
      sameSite: 'strict',
      secure: false
    });
  }
  if (!guard.running || event.url.pathname.startsWith('/mcp/local')) return null;
  if (known) return null;
  return new Response(
    'Uuli is running a command for a chat. A request from that command is refused.',
    { status: 403 }
  );
}
