// The user's own name for a draft, so a call script or a sign-off never says "[your name]". Read
// only from what the user told Uuli or sources they chose: their Mac account (with "This Mac" on),
// the reveal, or their git identity (with Code on). Never a guess from someone else's message.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AccessChoice } from '@uuli/contract';
import { memory } from '@uuli/memory';
import { accountFullName, isUnavailable } from '@uuli/platform';
import { readHome, isScratchCopy, isLiveScratchCopy } from '../homes.ts';
import { standing } from '../truth/now.ts';

function gitUserField(text: string, key: 'name' | 'email'): string | null {
  let inUser = false;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    const section = /^\[\s*([^\]\s"]+)[^\]]*\]$/.exec(line);
    if (section) {
      inUser = section[1].toLowerCase() === 'user';
      continue;
    }
    const m = inUser ? /^(name|email)\s*=\s*"?([^"#;]*?)"?\s*$/i.exec(line) : null;
    if (m?.[1].toLowerCase() === key && m[2]) return m[2].trim();
  }
  return null;
}

export function gitUserName(text: string): string | null {
  return gitUserField(text, 'name');
}

/** The git identity in the home's own config files, if any. */
function gitField(home: string, key: 'name' | 'email'): string | null {
  for (const file of ['.gitconfig', '.config/git/config']) {
    try {
      const value = gitUserField(readFileSync(join(home, file), 'utf8'), key);
      if (value) return value;
    } catch {
      // No such file: try the next.
    }
  }
  return null;
}

/** A name that reads as a person's: letters, at most four words, no address or handle. */
const looksLikeName = (s: string): boolean =>
  /^\p{L}[\p{L}'’.-]*(\s+\p{L}[\p{L}'’.-]*){0,3}$/u.test(s.trim());

/** Words that follow "my name is" without being a name: "my name is not Sam". */
const NOT_A_NAME = /^(not|no|actually|really|still|just|now|also|definitely|spelled|spelt)$/i;

/** The name in a line the user told Uuli: "My name is Theo Marsh, not Sam." gives "Theo Marsh". */
export function nameIn(words: string): string | null {
  const m = /\b(my name is|my name's|call me)\s+(.+)/i.exec(words.replace(/[‘’]/g, "'"));
  if (!m) return null;
  const tokens = m[2].split(/\s+/);
  const parts: string[] = [];
  for (const [i, raw] of tokens.entries()) {
    const word = raw.replace(/[^\p{L}]+$/u, '');
    if (!/^\p{L}[\p{L}'-]*$/u.test(word) || NOT_A_NAME.test(word)) break;
    const ends = raw !== word || i === tokens.length - 1;
    // A name is capitalised. "my name's theo" typed alone counts; "call me tomorrow" never does.
    const capital = /^\p{Lu}/u.test(word);
    if (!capital && (parts.length || !ends || !/name/i.test(m[1]))) break;
    parts.push(word.charAt(0).toUpperCase() + word.slice(1));
    if (ends || parts.length === 3) break;
  }
  return parts.length ? parts.join(' ') : null;
}

/** The name the user last told Uuli, in their own words kept as told lines, or null. */
export async function toldName(): Promise<string | null> {
  // What they told Uuli as it stands (the truth layer), newest first.
  const told = await standing({ sources: ['you'], slots: [null] }).catch(() => []);
  const newest = [...told].sort((a, b) => b.saidAt.localeCompare(a.saidAt));
  for (const c of newest) {
    const name = nameIn(c.words ?? c.text);
    if (name && looksLikeName(name)) return name;
  }
  return null;
}

/** A possible email for form review. Ignore private relay addresses for commits. */
export function gitEmail(choice: AccessChoice): string | null {
  const home = readHome();
  if (!home || !choice.sources?.git) return null;
  const address = gitField(home, 'email');
  return address && !/noreply/i.test(address) ? address : null;
}

/** Their git identity, when Code is read and the home has one that reads as a name. */
export function gitIdentity(choice: AccessChoice | null | undefined): string | null {
  const home = readHome();
  if (!choice?.sources?.git || !home) return null;
  const git = gitField(home, 'name');
  return git && looksLikeName(git) ? git : null;
}

/**
 * The user's name: what they told Uuli, else their own records: the Mac account's full name when
 * "This Mac" is read, else the reveal's, else their git identity when Code is read. A copy on a
 * login that is not theirs skips the reveal, whose name the AI may have taken from that login.
 * Null when none is known.
 */
export async function ownName(): Promise<string | null> {
  const told = await toldName();
  if (told) return told;
  const mem = await memory();
  const choice = await mem.getSetting<AccessChoice>('access').catch(() => null);
  // A scratch copy never reads this Mac, so the account's name is never the invented person's.
  if (choice?.sources?.system && !isScratchCopy()) {
    const account = await accountFullName().catch(() => '');
    if (typeof account === 'string' && !isUnavailable(account) && looksLikeName(account))
      return account.trim();
  }
  if (!isLiveScratchCopy()) {
    const reveal = await mem.latestReveal().catch(() => null);
    if (reveal?.name && looksLikeName(reveal.name)) return reveal.name.trim();
  }
  return gitIdentity(choice);
}

/**
 * The line a drafting prompt carries about the user's name. When Uuli does not know it, the AI is
 * told to write none, so it never signs with a name from its own account.
 */
export function nameLine(name: string | null): string {
  return name
    ? `Their name: ${name}. Use it only where the piece needs it, such as a call script ("this is ${name.split(/\s+/)[0]}") or a letter's sign-off; never write a [your name] blank.`
    : "Uuli does not know the user's name: write no name for them, not even in a sign-off or a payment reference, and never use a name from your own account or memory.";
}
