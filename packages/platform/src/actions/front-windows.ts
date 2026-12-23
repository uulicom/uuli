// The app in front on Windows and its window's title, straight from the
// window manager: no permission is needed and nothing is started. A store app
// runs inside a frame host window, so the app is the process behind the frame.
import { win32 } from 'node:path';
import { bindings, wide } from './win32.ts';

const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
const FRAME_HOST = 'applicationframehost.exe';

type Hwnd = unknown;

const win = bindings((k) => {
  const user32 = k.load('user32.dll');
  const kernel32 = k.load('kernel32.dll');
  const version = k.load('version.dll');
  const childProc = k.proto('bool __stdcall UuliChildProc(void *hwnd, intptr_t lParam)');
  return {
    address: (handle: Hwnd) => k.address(handle),
    GetLastInputInfo: user32.func('bool __stdcall GetLastInputInfo(void *info)') as (
      info: Buffer
    ) => boolean,
    GetTickCount: kernel32.func('uint32_t __stdcall GetTickCount()') as () => number,
    decodeText: (ptr: unknown, chars: number): string => k.decode(ptr, 'char16_t', chars),
    decodeWords: (ptr: unknown, n: number): number[] => k.decode(ptr, 'uint16_t', n),
    GetForegroundWindow: user32.func('void * __stdcall GetForegroundWindow()') as () => Hwnd,
    GetWindowTextW: user32.func(
      'int __stdcall GetWindowTextW(void *hwnd, uint16_t *text, int max)'
    ) as (hwnd: Hwnd, text: Buffer, max: number) => number,
    GetWindowThreadProcessId: user32.func(
      'uint32_t __stdcall GetWindowThreadProcessId(void *hwnd, _Out_ uint32_t *pid)'
    ) as (hwnd: Hwnd, pid: [number]) => number,
    EnumChildWindows: user32.func(
      'bool __stdcall EnumChildWindows(void *hwnd, UuliChildProc *proc, intptr_t lParam)'
    ) as (hwnd: Hwnd, proc: (child: Hwnd) => boolean, lParam: number) => boolean,
    OpenProcess: kernel32.func(
      'void * __stdcall OpenProcess(uint32_t access, bool inherit, uint32_t pid)'
    ) as (access: number, inherit: boolean, pid: number) => unknown,
    QueryFullProcessImageNameW: kernel32.func(
      'bool __stdcall QueryFullProcessImageNameW(void *process, uint32_t flags, uint16_t *name, _Inout_ uint32_t *size)'
    ) as (process: unknown, flags: number, name: Buffer, size: [number]) => boolean,
    CloseHandle: kernel32.func('bool __stdcall CloseHandle(void *handle)') as (
      handle: unknown
    ) => boolean,
    GetFileVersionInfoSizeW: version.func(
      'uint32_t __stdcall GetFileVersionInfoSizeW(str16 file, _Out_ uint32_t *ignored)'
    ) as (file: string, ignored: [number]) => number,
    GetFileVersionInfoW: version.func(
      'bool __stdcall GetFileVersionInfoW(str16 file, uint32_t ignored, uint32_t size, void *data)'
    ) as (file: string, ignored: number, size: number, data: Buffer) => boolean,
    VerQueryValueW: version.func(
      'bool __stdcall VerQueryValueW(void *block, str16 sub, _Out_ void **value, _Out_ uint32_t *size)'
    ) as (block: Buffer, sub: string, value: [unknown], size: [number]) => boolean
  };
});
type Win = Awaited<ReturnType<typeof win>>;

/** The process id behind a window, or 0 when the window is gone. */
function pidOf(w: Win, hwnd: Hwnd): number {
  const pid: [number] = [0];
  return w.GetWindowThreadProcessId(hwnd, pid) ? pid[0] : 0;
}

/** The full path of the program a process runs, or null when Windows will not say. */
function imageOf(w: Win, pid: number): string | null {
  const process = pid ? w.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) : null;
  if (!process) return null;
  try {
    const name = Buffer.alloc(4_096 * 2);
    const size: [number] = [4_096];
    return w.QueryFullProcessImageNameW(process, 0, name, size) ? wide(name, size[0]) : null;
  } finally {
    w.CloseHandle(process);
  }
}

/** The program's own name from its version details ("Notepad"), else its file name. */
const names = new Map<string, string>();
function nameOf(w: Win, image: string): string {
  const known = names.get(image);
  if (known) return known;
  const fallback = win32.basename(image).replace(/\.exe$/i, '');
  let name = fallback;
  const size = w.GetFileVersionInfoSizeW(image, [0]);
  const block = size ? Buffer.alloc(size) : null;
  if (block && w.GetFileVersionInfoW(image, 0, size, block)) {
    const value: [unknown] = [null];
    const len: [number] = [0];
    if (w.VerQueryValueW(block, '\\VarFileInfo\\Translation', value, len) && len[0] >= 4) {
      const [lang, codepage] = w.decodeWords(value[0], 2);
      const hex = (n: number) => n.toString(16).padStart(4, '0');
      const sub = `\\StringFileInfo\\${hex(lang)}${hex(codepage)}\\FileDescription`;
      if (w.VerQueryValueW(block, sub, value, len) && len[0] > 1) {
        name = w.decodeText(value[0], len[0]).replace(/\0.*$/, '').trim() || fallback;
      }
    }
  }
  names.set(image, name);
  return name;
}

/** The program behind a window, seeing through a store app's frame host. */
export async function windowImage(hwnd: Hwnd): Promise<string | null> {
  const w = await win();
  const pid = pidOf(w, hwnd);
  const image = imageOf(w, pid);
  if (!image || win32.basename(image).toLowerCase() !== FRAME_HOST) return image;
  let inner: number | null = null;
  w.EnumChildWindows(
    hwnd,
    (child) => {
      const p = pidOf(w, child);
      if (p && p !== pid) inner = p;
      return inner === null;
    },
    0
  );
  return (inner && imageOf(w, inner)) || image;
}

/** The name of the app a window belongs to, or null when Windows will not say. */
export async function windowApp(hwnd: Hwnd): Promise<string | null> {
  const image = await windowImage(hwnd);
  return image ? nameOf(await win(), image) : null;
}

export async function windowTitle(hwnd: Hwnd): Promise<string | null> {
  const w = await win();
  const text = Buffer.alloc(512 * 2);
  const chars = w.GetWindowTextW(hwnd, text, 512);
  const t = wide(text, chars).trim().replace(/\s+/g, ' ');
  return t ? t.slice(0, 200) : null;
}

export async function frontWindow(): Promise<Hwnd | null> {
  return (await win()).GetForegroundWindow() || null;
}

// Both clocks are 32-bit milliseconds since boot. A wrap is normal after about
// 49 days. GetLastInputInfo can briefly run ahead of the system clock.
export function elapsedInputMs(now: number, last: number): number {
  const elapsed = (now - last) >>> 0;
  return elapsed > 0xffff_ffff - 1_000 ? 0 : elapsed;
}

/** Time since input in this session. No keyboard or pointer events are requested. */
export async function idleMs(): Promise<number | null> {
  const w = await win();
  const info = Buffer.alloc(8);
  info.writeUInt32LE(info.length); // LASTINPUTINFO.cbSize, then dwTime
  return w.GetLastInputInfo(info) ? elapsedInputMs(w.GetTickCount(), info.readUInt32LE(4)) : null;
}

export async function frontApp(): Promise<string | null> {
  const hwnd = await frontWindow();
  const image = hwnd ? await windowImage(hwnd) : null;
  if (!image || /^(?:LockApp|LogonUI|winlogon)\.exe$|\.scr$/i.test(win32.basename(image)))
    return null;
  return nameOf(await win(), image);
}

/** Check both the translated display name and the executable, including Edge's fallback name. */
export function browserWindow(name: string, program: string): boolean {
  return /\b(edge|msedge|iexplore|chrome|chromium|brave|firefox|opera|vivaldi|arc|safari|browser|waterfox|librewolf|zen|floorp|thorium|duckduckgo)\b/i.test(
    name + ' ' + program
  );
}

export async function frontWindowTitle(expectedApp?: string, pages = true): Promise<string | null> {
  const w = await win();
  const hwnd = w.GetForegroundWindow();
  if (!hwnd) return null;
  const pid = pidOf(w, hwnd);
  const image = pid && (await windowImage(hwnd));
  if (!image) return null;
  const app = nameOf(w, image);
  if (expectedApp !== undefined && app !== expectedApp) return null;
  if (!pages && browserWindow(app, win32.basename(image))) return null;
  // A focus change must never attach the next app's title to this sample.
  const sameWindow = () => {
    const current = w.GetForegroundWindow();
    return current && w.address(current) === w.address(hwnd) && pidOf(w, current) === pid;
  };
  if (!sameWindow()) return null;
  const title = await windowTitle(hwnd);
  return sameWindow() && (await windowImage(hwnd)) === image ? title : null;
}
