// Everyday words are not things ("lol", "back", "want", "today" do not belong in Memory). A thing
// is a name: a project, a product, a place, a brand. A word the Mac's own dictionary lists in lower
// case ("time", "black"), or its plural or other ending, is an everyday word unless it names the
// person's own code. Where the system has no dictionary, a short list of modern words stands in.
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { breathe } from '@uuli/memory';

const DICTIONARY = '/usr/share/dict/words';

/** Words the old dictionary lacks that are everyday words now. */
const MODERN = new Set(
  `desktop laptop email emails online offline website websites app apps download downloads upload
   uploads login logout signup inbox username password homepage blog blogs podcast podcasts video
   videos photo photos screenshot screenshots wifi smartphone iphone android browser browsers
   chat chats text texts lol omg btw thanks thx okay yeah yes nope gonna wanna today tomorrow
   tonight yesterday weekend weekends folder folders file files update updates feature features
   setting settings account accounts profile profiles message messages meeting meetings
   localhost html css json api apis cookie cookies vibe vibes recording recordings transcript
   transcripts draft drafts gitroot`
    .split(/\s+/)
    .filter(Boolean)
);

let words: Set<string> | null = null;

function dictionary(): Set<string> {
  if (words) return words;
  words = new Set();
  try {
    for (const w of readFileSync(DICTIONARY, 'utf8').split('\n'))
      // Lower case only: "Amazon" and "Claude" are names in the dictionary too.
      if (w && w === w.toLowerCase()) words.add(w);
  } catch {
    // No dictionary on this system: the modern list alone.
  }
  return words;
}

/**
 * Reads the dictionary before it is first needed, giving the server's thread back as it goes: its
 * 235,000 words held the thread for 300 ms read at once
 * (docs/decisions/2026-12-08_the-server-never-holds-its-thread.md).
 */
export async function readDictionary(): Promise<void> {
  if (words) return;
  const into = new Set<string>();
  try {
    const all = (await readFile(DICTIONARY, 'utf8')).split('\n');
    for (let i = 0; i < all.length; i++) {
      if (i % 2_000 === 0) await breathe();
      const w = all[i];
      if (w && w === w.toLowerCase()) into.add(w);
    }
  } catch {
    // No dictionary on this system: the modern list alone.
  }
  words ??= into;
}

/** The forms a word may stand in for: "photos" photo, "recording" record, "hunters" hunter. */
function stems(w: string): string[] {
  const out = [w];
  if (w.endsWith('ies')) out.push(`${w.slice(0, -3)}y`);
  if (w.endsWith('es')) out.push(w.slice(0, -2));
  if (w.endsWith('s')) out.push(w.slice(0, -1));
  if (w.endsWith('ing')) out.push(w.slice(0, -3), `${w.slice(0, -3)}e`);
  if (w.endsWith('ed')) out.push(w.slice(0, -2), w.slice(0, -1));
  if (w.endsWith('er')) out.push(w.slice(0, -2), w.slice(0, -1));
  return out;
}

/** Whether a word is an everyday word rather than a name. */
export function plainWord(word: string): boolean {
  const w = word.toLowerCase();
  if (MODERN.has(w)) return true;
  const d = dictionary();
  return stems(w).some((s) => s.length >= 3 && (d.has(s) || MODERN.has(s)));
}

/** File endings glued onto a name: "screenrecording20261120at54343ammov" is a file. */
const FILE_END =
  /(mov|mp3|mp4|m4a|wav|md|rtf|sql|pdf|png|jpe?g|gif|heic|txt|csv|docx?|xlsx?|pptx?|zip|dmg|json|html?)$/;

/** Whether a thing's word is a file's name run together, not a name: digits, a file ending, long. */
export function fileWord(word: string): boolean {
  const w = word.toLowerCase();
  return (
    /\d{4,}/.test(w) ||
    w.length > 24 ||
    (w.length > 8 && FILE_END.test(w) && /\d/.test(w)) ||
    (/(rtf|sql|mov|mp3|mp4|pdf|docx?)$/.test(w) && w.length > 10)
  );
}

/** Endings a domain glued onto its name leaves behind: "googlecom" is google. */
const GLUED = /^(.{3,}?)(com|net|org|io|ai|app|dev|co|us|me)$/;

/** The name a glued domain stands for, when that name is known ("sunocom" suno). */
export function gluedName(word: string, known: ReadonlySet<string>): string | null {
  const m = GLUED.exec(word);
  return m && known.has(m[1]) ? m[1] : null;
}

/**
 * A thing's name as people write it, from the spellings it was seen with: "Monument Valley", not
 * "monumentvalley"; "zoom.us". Written as a name (capitals and
 * spaces) first, then with dots or dashes, then the word itself.
 */
export function thingName(token: string, aliases: readonly unknown[] = []): string {
  const same = aliases
    // A dot file or folder (".claude") is not how a name is written.
    .filter((a): a is string => typeof a === 'string' && a.trim().length > 0 && !a.startsWith('.'))
    .filter((a) => a.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '') === token.toLowerCase());
  const score = (a: string) =>
    (/[A-Z]/.test(a) ? 4 : 0) +
    (/\s/.test(a) ? 2 : 0) +
    (/[.-]/.test(a) ? 1 : 0) -
    (a === a.toUpperCase() ? 3 : 0);
  const best = [...same].sort((x, y) => score(y) - score(x) || x.length - y.length)[0] ?? token;
  // Seen only in lower case: a name still starts with a capital ("Bakervy"), a site stays as it is.
  return /^[a-z][a-z0-9]*$/.test(best) ? best[0].toUpperCase() + best.slice(1) : best;
}
