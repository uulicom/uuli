// The lock on Uuli's own server: only the Uuli window gets in. The Host check (`local-only.ts`)
// keeps out web pages that point a name at this Mac; this keeps out every other program and every
// other account on it, and web pages in development, where SvelteKit checks no origin.
//
// The shell makes a new key at each launch and hands it to Node as the first line on its stdin.
// Never in the environment: `ps -E` shows a process's starting environment to every program of
// this user, even after `delete process.env.X` (measured 10 Dec 2026). The window opens through
// `/sign-in?key=...&to=/path`, which sets the key as an HttpOnly, SameSite=Strict cookie and sends it
// on to `to`. Every request without that cookie is refused, except the MCP endpoints, which each
// answer to a token of their own (`/mcp`, `/mcp/local`, `/mcp/ask`), the sign-in itself, and the
// build's immutable files.
//
// With no shell (development, a scratch copy, the eval), the core makes its own key, keeps it in
// `sign-in-key` (0600) in its data folder for the dev shell and the tools, and prints a sign-in link.
// docs/decisions/2026-12-10_only-the-uuli-window-opens-uuli.md
import { disposableLogin } from './preview-login.ts';
import { readRelease } from './telemetry-release.ts';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { uuliHome } from '@uuli/memory';

/** The key: 32 random bytes as 64 hex characters, the way the shell writes it. */
const KEY = /^[0-9a-f]{64}$/;
/** The file the core keeps its own key in, in its data folder, when no shell gave it one. */
export const KEY_FILE = 'sign-in-key';
/** How long the core waits for the shell's key on stdin before it refuses every request. */
const SHELL_KEY_MS = 10_000;

interface SignIn {
  preview?: ReturnType<typeof disposableLogin>;
  /** The key, or null while it is not known yet or when the shell never sent one. */
  key: string | null;
  /** `app`: the shell holds the key. `own`: this process made it and printed the link. */
  from: 'app' | 'own';
  ready: Promise<void>;
}

// On globalThis, so `vite dev` reloading the hooks keeps one key for the whole process.
const held = globalThis as unknown as { uuliSignIn?: SignIn };

export interface StartSignIn {
  /** The port the sign-in link names. Default: PORT, else UULI_PORT, else 4600. */
  port?: number;
  env?: NodeJS.ProcessEnv;
  stdin?: NodeJS.ReadableStream;
}

/**
 * Learns the key once per process. In the app (UULI_APP=1) it is the first line on stdin, waited
 * for up to 10 seconds; with none, every request stays refused. Otherwise the process makes its
 * own, writes it to `sign-in-key` in its data folder and prints the sign-in link.
 */
export function startSignIn(opts: StartSignIn = {}): Promise<void> {
  if (held.uuliSignIn) return held.uuliSignIn.ready;
  const env = opts.env ?? process.env;
  const signIn: SignIn = {
    key: null,
    from: env.UULI_APP === '1' ? 'app' : 'own',
    ready: Promise.resolve()
  };
  held.uuliSignIn = signIn;
  signIn.ready =
    signIn.from === 'app'
      ? keyFrom(opts.stdin ?? process.stdin, SHELL_KEY_MS, readRelease).then((key) => {
          signIn.key = key;
          if (!key) console.error('uuli: the app sent no key, so every request is refused');
        })
      : Promise.resolve().then(() => {
          const port = opts.port ?? (Number(env.PORT || env.UULI_PORT) || 4600);
          signIn.preview = disposableLogin(port, env);
          if (env.UULI_PREVIEW_VERIFIER && !signIn.preview)
            throw Error('Invalid disposable preview.');
          signIn.key = signIn.preview ? randomBytes(32).toString('hex') : ownKey(port, env);
        });
  return signIn.ready;
}

/** The first line of `stream` when it is a key, or null on anything else, its end or `ms`. */
export function keyFrom(
  stream: NodeJS.ReadableStream,
  ms: number,
  suffix?: (line: string) => string | null
): Promise<string | null> {
  return new Promise((resolve) => {
    let got = '';
    const finish = (key: string | null) => {
      clearTimeout(timer);
      stream.off('data', onData);
      stream.off('end', onEnd);
      resolve(key);
    };
    const onData = (chunk: Buffer | string) => {
      got += String(chunk);
      const end = got.indexOf('\n');
      if (end >= 0) {
        const line = got.slice(0, end).trim();
        finish(KEY.test(line) ? line : (suffix?.(line) ?? null));
      } else if (got.length > 256) finish(null);
    };
    const onEnd = () => finish(null);
    const timer = setTimeout(() => finish(null), ms);
    stream.on('data', onData);
    stream.on('end', onEnd);
    stream.resume();
  });
}

function ownKey(port: number, env: NodeJS.ProcessEnv): string {
  const key = randomBytes(32).toString('hex');
  try {
    const folder = uuliHome();
    mkdirSync(folder, { recursive: true });
    const file = join(folder, KEY_FILE);
    writeFileSync(file, `${key}\n`, { mode: 0o600 });
    // A file left by an earlier run keeps its mode on a write: set it again.
    chmodSync(file, 0o600);
  } catch (e) {
    console.error('uuli: could not keep the sign-in key in the data folder', e);
  }
  if (!env.NODE_TEST_CONTEXT) console.log(`uuli: open Uuli at ${signInLink(port, key)}`);
  return key;
}

/** The link that lets a browser in: the sign-in with the key, then Home. */
export const signInLink = (port: number, key: string): string =>
  `http://127.0.0.1:${port}/sign-in?key=${key}`;

/** The cookie's name, with the port, so two Uulis on one Mac never overwrite each other's. */
export function cookieName(request: Request): string {
  const host = request.headers.get('host');
  const port = (host && URL.parse(`http://${host}`)?.port) || '80';
  return `uuli_key_${port}`;
}

const digest = (v: string) => createHash('sha256').update(v).digest();

// The shell has the launch key itself. A page only sends its HttpOnly cookie.
export function fromShell(request: Request): boolean {
  const state = held.uuliSignIn;
  return state?.from === 'app' && sameKey(request.headers.get('x-uuli-shell'), state.key);
}

// Bind the desktop shell to the exact checkout resolved by the core. Never expose
// the launch key to JavaScript in the WebView, the provider or the terminal.
export function terminalGrant(scope: {
  launch?: { name: string; command: string; cwd: string };
  phoneStart?: string;
  chat: string;
  session: string;
  projectId: string;
  worktreePath: string;
  identity: string;
  remote?: {
    binding: string;
    alias: string;
    folder: string;
    program: string;
    args: string[];
    open: boolean;
  };
}) {
  return signDesktopGrant('uuli-terminal-v1\0', { scope });
}

// The shell checks this random tab handle against its original signed chat.
// Ending does not need renewed file access, even after unlinking a checkout.
export function terminalEndGrant(chat: string, tab: string) {
  if (!/^[a-f0-9]{64}$/.test(tab)) return null;
  return signDesktopGrant('uuli-terminal-end-v1\0', { chat, tab });
}

// The signed URL is handed only to the native child, never to an offline artifact.
export function appPreviewGrant(chat: string, url: string, proof?: string) {
  const grant = signDesktopGrant('uuli-preview-v1\0', { chat, url, proof }, 10_000);
  return grant && JSON.stringify(grant);
}

function signDesktopGrant(domain: string, claims: Record<string, unknown>, lifetime = 60_000) {
  const state = held.uuliSignIn;
  if (state?.from !== 'app' || !state.key) return null;
  const expires = Date.now() + lifetime;
  const payload = JSON.stringify({ ...claims, expires });
  const signature = createHmac('sha256', state.key).update(domain).update(payload).digest('base64');
  return { payload, signature, expires };
}

/** Compares in constant time, whatever the lengths. */
function sameKey(given: string | null | undefined, key: string | null): boolean {
  if (!given || !key) return false;
  return timingSafeEqual(digest(given), digest(key));
}

/** What the lock reads of a request, as SvelteKit gives it. */
export interface Locked {
  url: URL;
  request: Request;
  cookies: { get(name: string): string | undefined };
}

/**
 * Paths that answer to a token of their own, never to the window's cookie: the user's AI
 * (`mcp.ts`), a chat's tools (`live/server.ts`) and Claude Code's permission prompt
 * (`ai/permit-server.ts`). A new MCP endpoint joins here only with a token of its own.
 */
const OWN_TOKEN = new Set(['/mcp', '/mcp/local', '/mcp/ask']);

/**
 * Null when the request may go on: it holds the window's cookie, or it is an MCP endpoint
 * (`OWN_TOKEN`) or an immutable build file. The sign-in answers here. Anything else gets a 401.
 */
export function lock(event: Locked): Response | null {
  const path = event.url.pathname;
  if (path === '/sign-in') return signIn(event);
  if (OWN_TOKEN.has(path) || path.startsWith('/_app/immutable/')) return null;
  const key = held.uuliSignIn?.key ?? null;
  if (sameKey(event.cookies.get(cookieName(event.request)), key)) return null;
  if (key && held.uuliSignIn?.preview?.(event.request)) {
    if (event.request.method === 'HEAD') return new Response(null, { status: 204 });
    return new Response(null, {
      status: 303,
      headers: {
        location: event.url.pathname,
        'set-cookie': `${cookieName(event.request)}=${key}; Path=/; HttpOnly; SameSite=Strict`,
        'cache-control': 'no-store',
        'referrer-policy': 'no-referrer'
      }
    });
  }
  return refuse(event.request);
}

/** The sign-in: a right key sets the cookie and goes on to `to`; a wrong one is refused. */
function signIn(event: Locked): Response {
  const key = held.uuliSignIn?.key ?? null;
  const given = event.url.searchParams.get('key');
  if (!key || event.request.method !== 'GET' || !sameKey(given, key)) return refuse(event.request);
  return new Response(null, {
    status: 303,
    headers: {
      location: onThisServer(event.url.searchParams.get('to')),
      'set-cookie': `${cookieName(event.request)}=${key}; Path=/; HttpOnly; SameSite=Strict`,
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer'
    }
  });
}

const NOWHERE = 'http://uuli.invalid';

/**
 * A path on this server to go on to, or `/`. Only a path that starts with one `/` and stays on
 * this origin, so the sign-in never sends a window anywhere else.
 */
export function onThisServer(to: string | null): string {
  if (!to || !to.startsWith('/') || to.startsWith('//') || to.startsWith('/\\')) return '/';
  const url = URL.parse(to, NOWHERE);
  if (!url || url.origin !== NOWHERE || url.pathname === '/sign-in') return '/';
  return url.pathname + url.search + url.hash;
}

/** A 401: a short page for a page load, a plain word for anything else. */
function refuse(request: Request): Response {
  const page =
    request.method === 'GET' &&
    (request.headers.get('sec-fetch-dest') === 'document' ||
      (request.headers.get('accept') ?? '').includes('text/html'));
  const headers = { 'cache-control': 'no-store' };
  if (!page) return new Response('unauthorized', { status: 401, headers });
  const line =
    held.uuliSignIn?.from === 'own'
      ? 'Open Uuli with the sign-in link it printed where it runs.'
      : 'Open Uuli from its window.';
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="color-scheme" content="light dark"><title>Uuli</title></head><body><p>${line}</p></body></html>`;
  return new Response(html, {
    status: 401,
    headers: { ...headers, 'content-type': 'text/html; charset=utf-8' }
  });
}
