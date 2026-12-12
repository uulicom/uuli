import { closeSync, openSync } from 'node:fs';
import { join } from 'node:path';
import { json } from '@sveltejs/kit';
import { IMESSAGE_DB, readCalendar } from '@uuli/funnel';
import { openItem, run as runFile, unavailable } from '@uuli/platform';
import { NO_HOME, readHome } from '#lib/server/homes.ts';

/**
 * The setup walkthrough: what macOS currently allows Uuli, and a way to open each System Settings
 * pane. Uuli never flips a switch itself; the user does, and can skip any.
 */
// Through the platform's runner, which never starts a Mac path on Windows; SIGTERM at the limit
// and execFile's 1 MB output limit, as before.
const run = async (file: string, args: string[]) => {
  const r = await runFile(file, args, {
    timeoutMs: 8000,
    maxBuffer: 1024 * 1024,
    killSignal: 'SIGTERM'
  });
  return r.ok ? r.stdout.trim() : '';
};

function canRead(path: string): boolean {
  try {
    closeSync(openSync(path, 'r'));
    return true;
  } catch {
    return false;
  }
}

export async function GET() {
  // Every check here is a macOS permission; elsewhere the walkthrough has nothing to ask.
  const off = unavailable('setup-permissions');
  if (off)
    return json({
      fullDisk: false,
      accessibility: false,
      calendars: [],
      messages: false,
      app: process.env.UULI_APP === '1',
      ...off
    });
  // The home this copy reads: a sandbox or a scratch copy shows nothing of the real Mac's.
  const home = readHome() ?? NO_HOME;
  const fullDisk = canRead(join(home, 'Library/Application Support/Knowledge/knowledgeC.db'));
  // Asked from a helper the app starts, so macOS answers for Uuli (or, in development, the terminal).
  const accessibility =
    (await run('/usr/bin/osascript', [
      '-l',
      'JavaScript',
      '-e',
      "ObjC.import('ApplicationServices'); $.AXIsProcessTrusted()"
    ])) === 'true';
  let calendars: string[] = [];
  if (fullDisk) {
    const r = await readCalendar(
      home,
      new Date(Date.now() - 60 * 86_400_000),
      new Date(Date.now() + 60 * 86_400_000)
    );
    if (r.ok) calendars = [...new Set(r.events.map((e) => e.calendar).filter(Boolean))];
  }
  return json({
    fullDisk,
    accessibility,
    calendars,
    messages: canRead(join(home, IMESSAGE_DB)),
    app: process.env.UULI_APP === '1'
  });
}

const PANES: Record<string, string> = {
  fulldisk: 'x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles',
  accessibility: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility',
  files: 'x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders',
  accounts: 'x-apple.systempreferences:com.apple.Internet-Accounts-Settings.extension',
  notifications: 'x-apple.systempreferences:com.apple.Notifications-Settings.extension',
  voices: 'x-apple.systempreferences:com.apple.Accessibility-Settings.extension?SpokenContent'
};

/** { open: 'fulldisk' | 'accessibility' | 'accounts' | 'notifications' | 'voices' } */
export async function POST({ request }) {
  const off = unavailable('setup-permissions');
  if (off) return json({ ok: false, ...off });
  const { open } = (await request.json()) as { open?: string };
  const url = open ? PANES[open] : undefined;
  if (!url) return json({ ok: false }, { status: 400 });
  await openItem(url, { timeoutMs: 8_000 });
  return json({ ok: true });
}
