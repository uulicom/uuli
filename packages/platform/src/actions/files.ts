// What Organize asks of the system about files: whether another app has one
// open or it is locked, and moving files to the Trash so the system's own Put
// Back works. On the Mac through Finder, `lsof` and `stat`; on Windows through
// the Recycle Bin and the file system (`./files-windows.ts`). Moving files into
// folders needs none of this and works everywhere.
import { renameSync } from 'node:fs';
import { os } from '../os.ts';
import { powershellJson } from '../powershell.ts';
import * as linux from './files-linux.ts';
import * as windows from './files-windows.ts';
import { runAction } from './run.ts';
import { unavailable, type Unavailable } from './unavailable.ts';

const FOLDER_DIALOG = `
import gi, json
gi.require_version("Gtk", "3.0")
from gi.repository import Gtk
picker = Gtk.FileChooserNative.new("Choose a project folder for Uuli", None,
    Gtk.FileChooserAction.SELECT_FOLDER, "Choose", "Cancel")
picker.set_local_only(True)
print(json.dumps(picker.get_filename() if picker.run() == Gtk.ResponseType.ACCEPT else None))
picker.destroy()
`;

// The picker only returns a path. The live-writes route checks the folder,
// shows it in the editor and waits for a separate click to grant access.
const PICK_WINDOWS = `Add-Type -AssemblyName System.Windows.Forms
[System.Windows.Forms.Application]::EnableVisualStyles()
$picker = New-Object System.Windows.Forms.FolderBrowserDialog
try {
  $picker.Description = 'Choose a project folder for Uuli'
  $picker.ShowNewFolderButton = $false
  $path = if ($picker.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { $picker.SelectedPath } else { '' }
  ConvertTo-Json -InputObject $path -Compress
} finally { $picker.Dispose() }`;

/** Native folder dialog. No project data or input paths in either script. */
export async function chooseProjectFolder(): Promise<string | null | Unavailable> {
  const off = unavailable('choose-folder');
  if (off) return off;
  if (os === 'win32') {
    const chosen = await powershellJson(PICK_WINDOWS, 300_000);
    if (typeof chosen !== 'string') throw new Error('Could not open the project folder picker.');
    return chosen || null;
  }
  if (os === 'linux') {
    const r = await runAction('/usr/bin/python3', ['-I', '-c', FOLDER_DIALOG], {
      timeoutMs: 300_000,
      maxBuffer: 64 * 1024
    });
    if (!r.ok) throw new Error('Could not open the project folder picker.');
    const path: unknown = JSON.parse(r.stdout);
    return typeof path === 'string' && path.startsWith('/') && !path.includes('\0') ? path : null;
  }
  const script = [
    'activate',
    'try',
    'return POSIX path of (choose folder with prompt "Choose a project folder for Uuli")',
    'on error number -128',
    'return ""',
    'end try'
  ];
  const result = await runAction(
    '/usr/bin/osascript',
    script.flatMap((line) => ['-e', line]),
    { timeoutMs: 300_000 }
  );
  if (!result.ok) throw new Error('Could not open the project folder picker.');
  const path = result.stdout.replace(/\n$/, '');
  return path || null;
}

const AS_TRASH = [
  'on run argv',
  'set out to ""',
  'repeat with p in argv',
  'try',
  'tell application "Finder" to set t to delete (POSIX file (contents of p) as alias)',
  'set out to out & "OK" & tab & (POSIX path of (t as alias)) & linefeed',
  'on error e',
  'set out to out & "ERR" & tab & e & linefeed',
  'end try',
  'end repeat',
  'return out',
  'end run'
];

/**
 * Moves files to the Trash through Finder, one call for the batch, so Put Back works. Answers
 * where each one landed in the Trash, or null for each Finder refused. On Windows each goes to
 * the Recycle Bin, or stays where it is if Windows would delete it for good instead.
 */
export async function trashFiles(paths: string[]): Promise<(string | null)[] | Unavailable> {
  const off = unavailable('organize-trash');
  if (off) return off;
  if (paths.length === 0) return [];
  if (os === 'linux') return linux.trashFiles(paths);
  if (os === 'win32') return windows.trashFiles(paths);
  const args = [...AS_TRASH.flatMap((l) => ['-e', l]), ...paths];
  const r = await runAction('/usr/bin/osascript', args, {
    timeoutMs: 120_000,
    maxBuffer: 8 * 1024 * 1024
  });
  const lines = r.stdout.split('\n').filter((l) => l.startsWith('OK\t') || l.startsWith('ERR\t'));
  if (!r.ok && lines.length === 0) return paths.map(() => null);
  return paths.map((_, i) => (lines[i]?.startsWith('OK\t') ? lines[i].slice(3) : null));
}

/**
 * Puts a file `trashFiles` moved back at `original`. Throws, as `renameSync` does, when it cannot.
 * On Windows the Recycle Bin's record of it goes too, so the bin no longer lists it.
 */
export function restoreFromTrash(trashed: string, original: string): void | Promise<void> {
  if (os === 'linux') return linux.restore(trashed, original);
  if (os === 'win32') return windows.restoreFromBin(trashed, original);
  renameSync(trashed, original);
}

/** The paths some app has open right now (`lsof`, this user's processes). */
export async function filesInUse(paths: string[]): Promise<Set<string> | Unavailable> {
  const off = unavailable('organize-in-use');
  if (off) return off;
  if (paths.length === 0) return new Set();
  if (os === 'linux') return linux.filesInUse(paths);
  if (os === 'win32') return windows.filesInUse(paths);
  const r = await runAction('/usr/sbin/lsof', ['-F', 'n', '--', ...paths], {
    maxBuffer: 8 * 1024 * 1024
  });
  const open = new Set<string>();
  for (const line of r.stdout.split('\n')) if (line.startsWith('n')) open.add(line.slice(1));
  return open;
}

/** The paths Finder shows as Locked (the `uchg` or `schg` flag); on Windows, read-only files. */
export async function lockedFiles(paths: string[]): Promise<Set<string> | Unavailable> {
  const off = unavailable('organize-in-use');
  if (off) return off;
  if (paths.length === 0) return new Set();
  if (os === 'linux') return linux.lockedFiles(paths);
  if (os === 'win32') return windows.lockedFiles(paths);
  const r = await runAction('/usr/bin/stat', ['-f', '%Sf\t%N', '--', ...paths], {
    maxBuffer: 8 * 1024 * 1024
  });
  const locked = new Set<string>();
  for (const line of r.stdout.split('\n')) {
    const tab = line.indexOf('\t');
    if (tab < 0) continue;
    if (/\b[us]chg\b/.test(line.slice(0, tab))) locked.add(line.slice(tab + 1));
  }
  return locked;
}
