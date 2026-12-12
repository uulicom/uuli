// Turns names, paths and domains into lowercase linking words. Tokens link an
// item to others across sources: a repo folder, a download site, a domain.

function words(list: string): ReadonlySet<string> {
  return new Set(list.split(/\s+/).filter(Boolean));
}

/** Common words that link nothing. */
export const STOP_WORDS: ReadonlySet<string> = words(
  `about after again also and any anything are backup before being copy could download
   downloads draft every everything file files final fixed folder from have here image
   images into just like more most mine new none only other over part please screen
   screenshot shot some such than that their them then there these they thing things this
   those untitled update updated very version what when where which with would your yours
   the for not but all was you my our its of to in on at by or an a is it be as me we us`
);

/** Folder names that say nothing about a project. */
export const GENERIC_PATH_WORDS: ReadonlySet<string> = words(
  `repositories repository repos repo platform src source apps app packages package code
   projects project gitroot github gitlab git work dev development users user home
   documents desktop downloads main master web site sites lib libs tmp temp test tests
   private var folders workspace workspaces sandbox scratch misc old archive clones forks
   local personal library mobile documents`
);

/** File extensions long enough to look like words. */
export const EXTENSION_WORDS: ReadonlySet<string> = words(
  `jpeg docx xlsx pptx html json heic webp webm flac aiff tiff epub mobi pages numbers
   keynote markdown yaml toml plist gzip jsonl mpeg opus wav mp3 mp4 pdf png jpg gif svg
   mov zip dmg pkg txt csv tsv`
);

/** Splits off the final extension: "a.tar.gz" gives ["a.tar", "gz"]. */
export function splitExt(name: string): { stem: string; ext: string } {
  const i = name.lastIndexOf('.');
  if (i <= 0 || i === name.length - 1) return { stem: name, ext: '' };
  const ext = name.slice(i + 1).toLowerCase();
  if (!/^[a-z0-9]{1,8}$/.test(ext)) return { stem: name, ext: '' };
  return { stem: name.slice(0, i), ext };
}

/**
 * Words in a file or app name: split on anything that is not a letter,
 * lowercase, at least `minLength` letters, no stop words or extensions.
 */
export function tokensFromName(name: string, minLength = 4): string[] {
  const { stem } = splitExt(name);
  const out = new Set<string>();
  for (const raw of stem.toLowerCase().split(/[^\p{L}]+/u)) {
    if (raw.length < minLength) continue;
    if (STOP_WORDS.has(raw) || EXTENSION_WORDS.has(raw)) continue;
    out.add(raw);
  }
  return [...out];
}

/**
 * Meaningful folder names in a path relative to a scan root:
 * "tidewick/repositories/platform" gives ["tidewick"].
 */
export function tokensFromPath(relPath: string): string[] {
  const out = new Set<string>();
  for (const segment of relPath.split('/')) {
    const word = segment.toLowerCase().replace(/^\.+/, '');
    if (word.length < 3 || GENERIC_PATH_WORDS.has(word) || STOP_WORDS.has(word)) continue;
    if (!/[a-z]/.test(word)) continue;
    out.add(word);
  }
  return [...out];
}

/** Two-part public suffixes common enough to matter for registrable names. */
const TWO_PART_SUFFIXES = words(
  `co.uk org.uk ac.uk gov.uk me.uk com.au net.au org.au co.nz co.jp ne.jp or.jp co.kr
   com.br com.mx com.cn com.tw com.hk co.in co.za com.sg com.tr github.io vercel.app
   pages.dev workers.dev netlify.app herokuapp.com web.app firebaseapp.com
   azurewebsites.net`
);

/** Lowercase host without "www." or a port, or null when not a web URL. */
export function hostOf(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  return normalizeHost(parsed.hostname);
}

export function normalizeHost(host: string): string {
  return host
    .toLowerCase()
    .replace(/:\d+$/, '')
    .replace(/^www\d*\./, '')
    .replace(/\.$/, '');
}

function isIp(host: string): boolean {
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(':');
}

/** "admin.bakervy.com" gives "bakervy.com". */
export function registrableDomain(host: string): string {
  const h = normalizeHost(host);
  if (isIp(h) || !h.includes('.')) return h;
  const parts = h.split('.');
  const lastTwo = parts.slice(-2).join('.');
  if (parts.length >= 3 && TWO_PART_SUFFIXES.has(lastTwo)) return parts.slice(-3).join('.');
  return lastTwo;
}

/** "admin.bakervy.com" gives "bakervy". */
export function registrableName(host: string): string {
  const d = registrableDomain(host);
  if (isIp(d) || !d.includes('.')) return d;
  return d.split('.')[0];
}
