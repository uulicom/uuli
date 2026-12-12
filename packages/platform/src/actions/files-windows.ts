// Organize's file checks and the Recycle Bin, on Windows.
//
// The Recycle Bin is reached through the shell's own file operation (COM, so
// Windows PowerShell runs it), one file at a time. Windows deletes a file for
// good, without asking, when it cannot recycle it (a network drive, a drive
// with the bin turned off, a file bigger than the bin), so before each delete
// Uuli asks the shell whether this one will be recycled and cancels it if
// not: a file is moved to the Recycle Bin or left where it is, never deleted
// (hard rule 5). The shell then says where the file landed
// (`<drive>\$Recycle.Bin\<user>\$R...`), which is what Undo puts back.
import { lstatSync, renameSync, rmSync } from 'node:fs';
import { win32 } from 'node:path';
import { powershell } from '../powershell.ts';
import { bindings } from './win32.ts';

const RECYCLE = String.raw`
using System;
using System.Runtime.InteropServices;

namespace Uuli {
  [ComImport, Guid("43826d1e-e718-42ee-bc55-a1e261c37bfe"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IShellItem {
    void BindToHandler(IntPtr pbc, [In] ref Guid bhid, [In] ref Guid riid, out IntPtr ppv);
    void GetParent(out IShellItem ppsi);
    void GetDisplayName(uint sigdn, [MarshalAs(UnmanagedType.LPWStr)] out string name);
    void GetAttributes(uint mask, out uint attributes);
    void Compare(IShellItem psi, uint hint, out int order);
  }

  [ComImport, Guid("04b0f1a7-9490-44bc-96e1-4296a31252e2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IFileOperationProgressSink {
    [PreserveSig] int StartOperations();
    [PreserveSig] int FinishOperations(int hr);
    [PreserveSig] int PreRenameItem(uint flags, IShellItem item, [MarshalAs(UnmanagedType.LPWStr)] string newName);
    [PreserveSig] int PostRenameItem(uint flags, IShellItem item, [MarshalAs(UnmanagedType.LPWStr)] string newName, int hr, IShellItem created);
    [PreserveSig] int PreMoveItem(uint flags, IShellItem item, IShellItem dest, [MarshalAs(UnmanagedType.LPWStr)] string newName);
    [PreserveSig] int PostMoveItem(uint flags, IShellItem item, IShellItem dest, [MarshalAs(UnmanagedType.LPWStr)] string newName, int hr, IShellItem created);
    [PreserveSig] int PreCopyItem(uint flags, IShellItem item, IShellItem dest, [MarshalAs(UnmanagedType.LPWStr)] string newName);
    [PreserveSig] int PostCopyItem(uint flags, IShellItem item, IShellItem dest, [MarshalAs(UnmanagedType.LPWStr)] string newName, int hr, IShellItem created);
    [PreserveSig] int PreDeleteItem(uint flags, IShellItem item);
    [PreserveSig] int PostDeleteItem(uint flags, IShellItem item, int hr, IShellItem created);
    [PreserveSig] int PreNewItem(uint flags, IShellItem dest, [MarshalAs(UnmanagedType.LPWStr)] string newName);
    [PreserveSig] int PostNewItem(uint flags, IShellItem dest, [MarshalAs(UnmanagedType.LPWStr)] string newName, [MarshalAs(UnmanagedType.LPWStr)] string template, uint attributes, int hr, IShellItem created);
    [PreserveSig] int UpdateProgress(uint total, uint soFar);
    [PreserveSig] int ResetTimer();
    [PreserveSig] int PauseTimer();
    [PreserveSig] int ResumeTimer();
  }

  [ComImport, Guid("947aab5f-0a5c-4c13-b4d6-4bf7836fc9f8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IFileOperation {
    uint Advise(IFileOperationProgressSink sink);
    void Unadvise(uint cookie);
    void SetOperationFlags(uint flags);
    void SetProgressMessage([MarshalAs(UnmanagedType.LPWStr)] string message);
    void SetProgressDialog(IntPtr dialog);
    void SetProperties(IntPtr properties);
    void SetOwnerWindow(IntPtr hwnd);
    void ApplyPropertiesToItem(IShellItem item);
    void ApplyPropertiesToItems(IntPtr items);
    void RenameItem(IShellItem item, [MarshalAs(UnmanagedType.LPWStr)] string newName, IFileOperationProgressSink sink);
    void RenameItems(IntPtr items, [MarshalAs(UnmanagedType.LPWStr)] string newName);
    void MoveItem(IShellItem item, IShellItem dest, [MarshalAs(UnmanagedType.LPWStr)] string newName, IFileOperationProgressSink sink);
    void MoveItems(IntPtr items, IShellItem dest);
    void CopyItem(IShellItem item, IShellItem dest, [MarshalAs(UnmanagedType.LPWStr)] string newName, IFileOperationProgressSink sink);
    void CopyItems(IntPtr items, IShellItem dest);
    void DeleteItem(IShellItem item, IFileOperationProgressSink sink);
    void DeleteItems(IntPtr items);
    void NewItem(IShellItem dest, uint attributes, [MarshalAs(UnmanagedType.LPWStr)] string name, [MarshalAs(UnmanagedType.LPWStr)] string template, IFileOperationProgressSink sink);
    void PerformOperations();
    [return: MarshalAs(UnmanagedType.Bool)] bool GetAnyOperationsAborted();
  }

  public class RecycleSink : IFileOperationProgressSink {
    // TSF_DELETE_RECYCLE_IF_POSSIBLE: without it, this delete would be for good.
    const uint RECYCLE_IF_POSSIBLE = 0x80;
    const int E_ABORT = unchecked((int)0x80004004);
    const uint SIGDN_FILESYSPATH = 0x80058000;
    public string Landed;
    public string Refused;
    public int PreDeleteItem(uint flags, IShellItem item) {
      if ((flags & RECYCLE_IF_POSSIBLE) != 0) return 0;
      Refused = "it would be deleted for good, not moved to the Recycle Bin";
      return E_ABORT;
    }
    public int PostDeleteItem(uint flags, IShellItem item, int hr, IShellItem created) {
      if (hr >= 0 && created != null) created.GetDisplayName(SIGDN_FILESYSPATH, out Landed);
      return 0;
    }
    public int StartOperations() { return 0; }
    public int FinishOperations(int hr) { return 0; }
    public int PreRenameItem(uint f, IShellItem i, string n) { return 0; }
    public int PostRenameItem(uint f, IShellItem i, string n, int hr, IShellItem c) { return 0; }
    public int PreMoveItem(uint f, IShellItem i, IShellItem d, string n) { return 0; }
    public int PostMoveItem(uint f, IShellItem i, IShellItem d, string n, int hr, IShellItem c) { return 0; }
    public int PreCopyItem(uint f, IShellItem i, IShellItem d, string n) { return 0; }
    public int PostCopyItem(uint f, IShellItem i, IShellItem d, string n, int hr, IShellItem c) { return 0; }
    public int PreNewItem(uint f, IShellItem d, string n) { return 0; }
    public int PostNewItem(uint f, IShellItem d, string n, string t, uint a, int hr, IShellItem c) { return 0; }
    public int UpdateProgress(uint total, uint soFar) { return 0; }
    public int ResetTimer() { return 0; }
    public int PauseTimer() { return 0; }
    public int ResumeTimer() { return 0; }
  }

  public static class RecycleBin {
    [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
    static extern void SHCreateItemFromParsingName(string path, IntPtr bindContext, [In] ref Guid iid, out IShellItem item);

    // FOF_SILENT | FOF_NOCONFIRMATION | FOF_ALLOWUNDO | FOF_NOCONFIRMMKDIR | FOF_NOERRORUI:
    // to the Recycle Bin, with no window and no question.
    const uint FLAGS = 0x4 | 0x10 | 0x40 | 0x200 | 0x400;
    static readonly Guid CLSID_FileOperation = new Guid("3ad05575-8857-4850-9277-11b85bdb8e09");

    // "OK<tab>where it landed", or "ERR<tab>why it stayed".
    public static string Recycle(string path) {
      Guid iid = typeof(IShellItem).GUID;
      IShellItem item;
      try { SHCreateItemFromParsingName(path, IntPtr.Zero, ref iid, out item); }
      catch (Exception e) { return "ERR\t" + e.Message; }
      IFileOperation op = (IFileOperation)Activator.CreateInstance(Type.GetTypeFromCLSID(CLSID_FileOperation));
      try {
        RecycleSink sink = new RecycleSink();
        op.SetOperationFlags(FLAGS);
        op.DeleteItem(item, sink);
        try { op.PerformOperations(); } catch (COMException) { }
        if (sink.Landed != null) return "OK\t" + sink.Landed;
        return "ERR\t" + (sink.Refused ?? "the shell did not move it");
      } finally {
        Marshal.ReleaseComObject(op);
        Marshal.ReleaseComObject(item);
      }
    }
  }
}
`;

const TRASH = `
Add-Type -TypeDefinition @'
${RECYCLE}
'@
foreach ($p in $in.paths) {
  $line = [Uuli.RecycleBin]::Recycle($p) -replace '[\\r\\n]', ' '
  [Console]::Out.WriteLine($line)
}
`;

/**
 * Moves each file to the Recycle Bin, or leaves it where it is. Answers where each landed, or
 * null for each that stayed.
 */
export async function trashFiles(paths: string[]): Promise<(string | null)[]> {
  const r = await powershell(TRASH, {
    input: { paths: paths.map((p) => win32.resolve(p)) },
    timeoutMs: 120_000
  });
  const lines = r.stdout.split(/\r?\n/).filter((l) => /^(OK|ERR)\t/.test(l));
  return paths.map((_, i) => (lines[i]?.startsWith('OK\t') ? lines[i].slice(3) : null));
}

/**
 * The Recycle Bin's own record of a file it holds: `$R...` is the file, `$I...` beside it says
 * where it came from. Null when `trashed` is not a file in a Recycle Bin.
 */
export function binRecord(trashed: string): string | null {
  const name = win32.basename(trashed);
  const bin = win32.basename(win32.dirname(win32.dirname(trashed)));
  if (!/^\$R/i.test(name) || bin.toLowerCase() !== '$recycle.bin') return null;
  return win32.join(win32.dirname(trashed), `$I${name.slice(2)}`);
}

/**
 * Puts a file back from the Recycle Bin, as the bin's own Restore does: the file moves back to
 * `original`, and the bin's record of it goes, so the bin no longer lists it. Throws, as
 * `renameSync` does, when the file cannot move; the record then stays with it.
 */
export function restoreFromBin(trashed: string, original: string): void {
  renameSync(trashed, original);
  const record = binRecord(trashed);
  // The record is the bin's bookkeeping (where the file came from), never the user's data.
  if (record) rmSync(record, { force: true });
}

const ERROR_SHARING_VIOLATION = 32;
const ERROR_LOCK_VIOLATION = 33;

const win = bindings((k) => {
  const kernel32 = k.load('kernel32.dll');
  return {
    CreateFileW: kernel32.func(
      'void * __stdcall CreateFileW(str16 name, uint32_t access, uint32_t share, void *security, uint32_t disposition, uint32_t flags, void *template)'
    ) as (
      name: string,
      access: number,
      share: number,
      security: null,
      disposition: number,
      flags: number,
      template: null
    ) => unknown,
    CloseHandle: kernel32.func('bool __stdcall CloseHandle(void *handle)') as (
      handle: unknown
    ) => boolean,
    GetLastError: kernel32.func('uint32_t __stdcall GetLastError()') as () => number,
    address: (handle: unknown): bigint => k.address(handle)
  };
});

/**
 * The files another program has open right now. Each is opened for reading and shared with no
 * one, which Windows refuses while any other program holds the file open; the handle is closed
 * at once and nothing is read.
 */
export async function filesInUse(paths: string[]): Promise<Set<string>> {
  const w = await win();
  const GENERIC_READ = 0x80000000;
  const OPEN_EXISTING = 3;
  const INVALID_HANDLE_VALUE = 2n ** 64n - 1n;
  const open = new Set<string>();
  for (const path of paths) {
    const handle = w.CreateFileW(path, GENERIC_READ, 0, null, OPEN_EXISTING, 0, null);
    if (handle && w.address(handle) !== INVALID_HANDLE_VALUE) {
      w.CloseHandle(handle);
      continue;
    }
    const error = w.GetLastError();
    if (error === ERROR_SHARING_VIOLATION || error === ERROR_LOCK_VIOLATION) open.add(path);
  }
  return open;
}

/** The files marked read-only, the nearest Windows has to a file the user locked. */
export function lockedFiles(paths: string[]): Set<string> {
  const locked = new Set<string>();
  for (const path of paths) {
    try {
      // Node reports a read-only file with no write permission for anyone.
      if ((lstatSync(path).mode & 0o222) === 0) locked.add(path);
    } catch {
      // Gone since the plan was made: Organize's own check reports it as missing.
    }
  }
  return locked;
}
