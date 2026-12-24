// Pass local files to the Windows shell as data. Starting a hidden explorer.exe
// neither guarantees a visible window nor tells us whether the action succeeded.
import { bindings, wide } from './win32.ts';
import { pathToFileURL } from 'node:url';
import { win32 } from 'node:path';

const shell = bindings((k) => {
  const ole = k.load('ole32.dll');
  const windows = k.load('shell32.dll');
  return {
    initialize: ole.func('int32_t __stdcall CoInitializeEx(void *, uint32_t)'),
    uninitialize: ole.func('void __stdcall CoUninitialize()'),
    execute: windows.func(
      'intptr_t __stdcall ShellExecuteW(void *, str16, str16, str16, str16, int)'
    ),
    item: windows.func('void * __stdcall ILCreateFromPathW(str16)'),
    free: windows.func('void __stdcall ILFree(void *)'),
    select: windows.func(
      'int32_t __stdcall SHOpenFolderAndSelectItems(void *, uint32_t, void *, uint32_t)'
    ),
    association: k
      .load('shlwapi.dll')
      .func(
        'int32_t __stdcall AssocQueryStringW(uint32_t, uint32_t, str16, str16, uint16_t *, _Inout_ uint32_t *)'
      )
  };
});

// Require a full path, including its own drive or network share.
export function shellPath(path: string) {
  const local = win32.normalize(path);
  if (!/^(?:[a-zA-Z]:\\|\\\\[^\\])/.test(local) || /["\0]/.test(local)) return null;
  return local;
}

export async function fileAction(
  path: string,
  action: 'open' | 'select' | 'browser',
  unchanged?: () => boolean
): Promise<boolean> {
  const local = shellPath(path);
  if (!local) return false;
  try {
    const api = await shell();
    // Use the existing apartment if Node already chose another threading model.
    const status = api.initialize(null, 2);
    try {
      if (action === 'select') {
        const item = api.item(local);
        if (!item) return false;
        try {
          return api.select(item, 0, null, 0) === 0;
        } finally {
          api.free(item);
        }
      }
      if (action === 'open') return api.execute(null, 'open', local, null, null, 1) > 32;
      // ASSOCF_IS_PROTOCOL + ASSOCSTR_EXECUTABLE. Never parse or run a registry
      // command line. Only the URI of the unchanged file is passed to the browser.
      const buffer = Buffer.alloc(65536);
      if (api.association(0x1000, 2, 'https', 'open', buffer, [buffer.length / 2]) !== 0)
        return false;
      const browser = wide(buffer);
      if (!/^[a-z]:\\.+\.exe$/i.test(browser) || !unchanged?.()) return false;
      return (
        api.execute(null, 'open', browser, pathToFileURL(local, { windows: true }).href, null, 1) >
        32
      );
    } finally {
      if (status >= 0) api.uninitialize();
    }
  } catch {
    return false;
  }
}
