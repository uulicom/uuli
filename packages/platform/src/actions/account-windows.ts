// The account's display name on Windows, from the security API through koffi:
// about 0.7 ms a call, where PowerShell would take a quarter of a second to
// start. For a Microsoft account it is the name on that
// account; for a local one, the full name set for it.
import { bindings } from './win32.ts';

/** `EXTENDED_NAME_FORMAT`'s NameDisplay: the account's full name. */
const NAME_DISPLAY = 3;
/** Characters, with room for the NUL; a longer name is not a name a person types. */
const MAX_CHARS = 512;

const win = bindings((k) => {
  const secur32 = k.load('secur32.dll');
  return {
    GetUserNameExW: secur32.func(
      'bool __stdcall GetUserNameExW(int format, uint16_t *name, _Inout_ uint32_t *size)'
    ) as (format: number, name: Buffer, size: [number]) => boolean
  };
});

/** The display name, or '' when the account has none or Windows will not say. Never throws. */
export async function accountFullName(): Promise<string> {
  const buf = Buffer.alloc(MAX_CHARS * 2);
  const size: [number] = [MAX_CHARS];
  try {
    const w = await win();
    // Fails (ERROR_NONE_MAPPED) when the account has no display name: the same '' as no name.
    if (!w.GetUserNameExW(NAME_DISPLAY, buf, size)) return '';
  } catch {
    // The library or the call failed: no name, as when the Mac's `id -F` fails. Its callers
    // (Organize) work without one, so a failure here must not stop them.
    return '';
  }
  return buf.toString('utf16le', 0, size[0] * 2).trim();
}
