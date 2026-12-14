import { memory } from '@uuli/memory';
import { sensitiveInput } from './direct-input.ts';

export type Spelling = { write: string; heard: string[] };
type OldSpelling = { write: string; heard: string };
const key = 'dictationVocabulary';
const builtIn = { write: 'Uuli', heard: ['Ooly', 'OOlee', 'Uli', 'Oli'] };

export async function vocabulary(): Promise<Spelling[]> {
  const stored = await (await memory()).getSetting<{ entries: Spelling[] } | OldSpelling[]>(key);
  // A grouped list, even an empty one, reflects the person's edits to the defaults.
  if (stored && !Array.isArray(stored)) return stored.entries;

  const groups = new Map<string, Spelling>();
  const taken = new Map<string, string>();
  for (const { write, heard } of stored ?? []) {
    const entry: Spelling = groups.get(write) ?? { write, heard: [] };
    taken.set(write.toLowerCase(), write);
    if (heard) {
      entry.heard.push(heard);
      taken.set(heard.toLowerCase(), write);
    }
    groups.set(write, entry);
  }
  // Respect any preferred spelling or alias the person already uses.
  const preferred = taken.get(builtIn.write.toLowerCase()) ?? builtIn.write;
  if (preferred.toLowerCase() === builtIn.write.toLowerCase()) {
    const entry: Spelling = groups.get(preferred) ?? { write: preferred, heard: [] };
    entry.heard.push(...builtIn.heard.filter((word) => !taken.has(word.toLowerCase())));
    groups.set(preferred, entry);
  }
  return [...groups.values()];
}

function clean(value: unknown) {
  if (typeof value !== 'string' || value.length > 100 || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(value))
    return null;
  return value.normalize().trim().replace(/\s+/g, ' ');
}

export async function saveVocabulary(
  input: unknown
): Promise<{ entries: Spelling[] } | { error: string }> {
  const limit = 'Use up to 1,000 spellings, including “Heard as” tags.';
  if (!Array.isArray(input) || input.length > 1000) return { error: limit };
  const groups = new Map<string, Spelling>();
  const spellings = new Map<string, string>();
  let count = 0;
  for (const item of input) {
    const write = clean(item?.write);
    const heard = item?.heard ?? [];
    if (!write || !Array.isArray(heard))
      return { error: 'Enter a preferred spelling and use Enter to add tags.' };
    count += 1 + heard.length;
    if (count > 1000) return { error: limit };
    const entry: Spelling = groups.get(write) ?? { write, heard: [] };
    for (const value of [write, ...heard]) {
      const word = clean(value);
      if (!word || !/[\p{L}\p{N}]/u.test(word))
        return { error: 'Use a word or phrase of up to 100 characters on one line in each field.' };
      if (sensitiveInput(write, word))
        return { error: 'Leave secrets and access codes out of your vocabulary.' };
      const match = word.toLowerCase();
      const existing = spellings.get(match);
      if (existing && existing !== write)
        return { error: 'That word already has a different spelling. Edit its entry first.' };
      if (!existing && word !== write) entry.heard.push(word);
      spellings.set(match, write);
    }
    groups.set(write, entry);
  }
  const entries = [...groups.values()];
  await (await memory()).setSetting(key, { entries });
  return { entries };
}

/** Match the longest whole phrase first. A replacement never becomes input to another match. */
export function applyVocabulary(text: string, entries: Spelling[]): string {
  if (!entries.length) return text;
  const replacements = new Map<string, string>();
  for (const { write, heard } of entries) {
    replacements.set(write.toLowerCase(), write);
    for (const word of heard) replacements.set(word.toLowerCase(), write);
  }
  const alternatives = [...replacements.keys()]
    .sort((a, b) => b.length - a.length)
    .map((phrase) => phrase.split(' ').map(RegExp.escape).join('[ \\t]+'))
    .join('|');
  const word = '[\\p{L}\\p{M}\\p{N}_]';
  const pattern = new RegExp('(?<!' + word + ')(?:' + alternatives + ')(?!' + word + ')', 'giu');
  return text
    .normalize()
    .replace(
      pattern,
      (match) => replacements.get(match.toLowerCase().replace(/\s+/g, ' ')) ?? match
    );
}

// These sounds warrant a second listen, never an automatic replacement.
const sound = /^(?:hulu|only|fully|ooli|ouli|oolie|hoolie|ooh?[ -]l(?:ee|i)|who lives|who lee)$/i;
const words =
  /(?:who lives|who lee|ooh?[ -]l(?:ee|i)|uuli['’]s)(?![\p{L}\p{M}\p{N}_])|[\p{L}\p{M}\p{N}_]+/giu;

/** Compare the same audio with and without the name hint. Keep the first pass's
 * punctuation and every other word, including the whole ending on a disagreement. */
export async function refineUuli(
  text: string,
  entries: Spelling[],
  listenAgain: () => Promise<string>
): Promise<string> {
  const preferred = entries.find(({ write }) => write.toLowerCase() === 'uuli');
  if (!preferred) return text;
  const saved = new Set(entries.map(({ write }) => write.toLowerCase()));
  const possible = (word: string) => sound.test(word) && !saved.has(word.toLowerCase());
  const original = text.match(words) ?? [];
  if (!original.some(possible)) return text;
  try {
    const second = applyVocabulary(await listenAgain(), entries).match(words) ?? [];
    if (second.length !== original.length) return text;
    let i = 0;
    let agrees = true;
    const revised = text.replace(words, (word) => {
      const other = second[i++].toLowerCase();
      if (word.toLowerCase() === other) return word;
      if (possible(word)) {
        if (other === 'uuli') return preferred.write;
        if (word.toLowerCase() === 'who lives' && /^uuli['’]s$/.test(other))
          return preferred.write + other.slice(-2);
      }
      agrees = false;
      return word;
    });
    return agrees ? revised : text;
  } catch {
    return text;
  }
}
