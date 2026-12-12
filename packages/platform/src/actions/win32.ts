// Windows system calls go through koffi, a prebuilt FFI library. It is imported
// here only, and only when a Windows branch first asks for it, so the Mac and
// Linux never load it. Each action file declares the calls it makes with
// `bindings`, and they are looked up once, on first use.
import type KoffiModule from 'koffi';

export type Koffi = typeof KoffiModule;

let koffi: Promise<Koffi> | undefined;

/** `make(koffi)` run once, on the first call; every later call gets the same answer. */
export function bindings<T>(make: (k: Koffi) => T): () => Promise<T> {
  let made: Promise<T> | undefined;
  return () => (made ??= (koffi ??= import('koffi').then((m) => m.default)).then(make));
}

/** A UTF-16 string a call wrote into `buf`, up to its first NUL or `chars` characters. */
export function wide(buf: Buffer, chars = buf.length / 2): string {
  const text = buf.toString('utf16le', 0, Math.min(chars * 2, buf.length));
  const nul = text.indexOf('\0');
  return nul < 0 ? text : text.slice(0, nul);
}
