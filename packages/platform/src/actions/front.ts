// The app in front and its front window's title, for the watcher's note of the
// day. On the Mac `lsappinfo` needs no permission, the title needs
// Accessibility and is null without it; both go through `run` (SIGKILL at the
// limit), as the watcher ran them before. On Windows both come from the window
// manager (`./front-windows.ts`) and need no permission, so nothing there asks
// the person first: the title is read only when the caller says they turned on
// "Note window titles" (`allowedOnWindows`). `index.ts` exports no other way to
// the title, so that yes cannot be skipped. The Mac never looks at it.
import { run } from '../exec.ts';
import { os } from '../os.ts';
import { linuxFocus } from './front-linux.ts';
import * as windows from './front-windows.ts';
import { unavailable, type Unavailable } from './unavailable.ts';

/** Milliseconds since input in the current Windows session, or null when unknown. */
export async function windowsIdleMs(): Promise<number | null> {
  return os === 'win32' ? windows.idleMs() : null;
}

/** The app in front. An idle GNOME session reports the gap instead of an app. */
export async function frontApp(
  onIdle?: (ms: number) => void
): Promise<string | null | Unavailable> {
  const off = unavailable('watch-front-app');
  if (off) return off;
  if (os === 'linux') return linuxFocus(null, run, process.env, onIdle);
  if (os === 'win32') return windows.frontApp();
  const asn = await run('/usr/bin/lsappinfo', ['front'], { timeoutMs: 3_000 });
  if (!asn.ok || !asn.stdout.trim()) return null;
  const info = await run('/usr/bin/lsappinfo', ['info', '-only', 'name', asn.stdout.trim()], {
    timeoutMs: 3_000
  });
  const m = /"(?:LSDisplayName|name)"\s*=\s*"([^"]+)"/.exec(info.stdout);
  return m?.[1] ?? null;
}

/**
 * The front window's title, at most 200 characters; null without a window, on the Mac without
 * Accessibility, or on Windows unless `allowedOnWindows` (the person's "Note window titles").
 */
export async function frontWindowTitle({
  allowedOnWindows,
  allowedOnLinux,
  expectedApp,
  pages
}: {
  allowedOnWindows: boolean;
  allowedOnLinux?: boolean;
  /** Capture only the previously sampled app, and skip browser titles when pages are off. */
  expectedApp?: string;
  pages?: boolean;
}): Promise<string | null | Unavailable> {
  const off = unavailable('watch-window-titles');
  if (off) return off;
  if (os === 'win32') return allowedOnWindows ? windows.frontWindowTitle(expectedApp, pages) : null;
  if (os === 'linux') return allowedOnLinux && expectedApp ? linuxFocus(expectedApp) : null;
  const r = await run(
    '/usr/bin/osascript',
    [
      '-l',
      'JavaScript',
      '-e',
      "const p = Application('System Events').applicationProcesses.whose({ frontmost: true })[0]; let t = ''; try { t = p.windows[0].name() || ''; } catch (e) {} t"
    ],
    { timeoutMs: 3_000 }
  );
  const t = r.ok ? r.stdout.trim().replace(/\s+/g, ' ') : '';
  return t && t !== 'missing value' ? t.slice(0, 200) : null;
}
