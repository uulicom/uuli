const KEY_SHAPES = [
  /\bAuthorization\s*:\s*Bearer[ \t]+[A-Za-z0-9._~+/-]+=*(?=\s|$)/i,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\b(?:sk|pk|rk)[-_](?:live|test|proj|ant)?[-_]?[A-Za-z0-9_-]{16,}/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
  /\bAIza[0-9A-Za-z_-]{30,}/,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\./,
  /\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:[^\s@/]+@/i
];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const GIT_HASH = /^[0-9a-f]{7,40}$/i;

function entropy(s: string): number {
  const counts = new Map<string, number>();
  for (const ch of s) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let h = 0;
  for (const c of counts.values()) {
    const p = c / s.length;
    h -= p * Math.log2(p);
  }
  return h;
}

// Slashes can be both Base64 and path separators. Only treat a run as a path
// if every component reads like words. Never skip the rest of the message.
function pathWord(word: string) {
  return /^(?:[A-Za-z][a-z]{0,22}|[A-Z]{2,6}|[0-9]{1,6})$/.test(word);
}

function filePart(part: string) {
  const words = part.split(/[-_]/);
  return words.every(
    (word, i) =>
      pathWord(word) ||
      // Source identifiers, revision numbers and short Git suffixes on checkout names.
      /^[A-Za-z][a-z]{1,22}(?:[A-Z][a-z]{2,22}){1,5}$/.test(word) ||
      /^(?:[vV]\d{1,4}|[qQ][1-4])$/.test(word) ||
      (i > 0 && i === words.length - 1 && /^[a-f0-9]{7,12}$/i.test(word))
  );
}

function wordPath(text: string, start: number, run: string) {
  if (!run.includes('/')) return false;
  const prefix = text.slice(Math.max(0, start - 265), start);
  const parts = run.split('/');
  // With an explicit port the candidate starts after the colon, not at the domain.
  if (
    /^[1-9]\d{0,4}$/.test(parts[0]) &&
    Number(parts[0]) <= 65535 &&
    /\bhttps?:\/\/[a-z0-9.-]+:$/i.test(prefix)
  ) {
    parts.shift();
    if (!parts.at(-1)) parts.pop();
    return parts.length > 0 && parts.every((part) => /^[a-z]{1,23}(?:-[a-z]{1,23})*$/.test(part));
  }
  const web = /^[a-z]{2,24}$/i.test(parts[0]) && /\bhttps?:\/\/[a-z0-9.-]+\.$/i.test(prefix);
  if (web) {
    parts.shift(); // The match begins at the top-level domain.
  } else {
    // Absolute, home and relative paths, including quoted paths in prose.
    if (start && !/[\s~.\x60'"(\[<]$/.test(prefix)) return false;
    if (!parts[0]) parts.shift();
  }
  if (!parts.at(-1)) parts.pop();
  return (
    parts.length > 0 &&
    parts.every((part) => (web ? part.split(/[-_]/).every(pathWord) : filePart(part)))
  );
}

/** A run of 24 or more key-like characters that mixes cases or digits and looks random. */
function randomIndex(text: string): number {
  for (const m of text.matchAll(/[A-Za-z0-9+/=_-]{24,}/g)) {
    const s = m[0];
    if (UUID.test(s) || GIT_HASH.test(s)) continue;
    // Words joined by dashes or underscores (a slug, a file name) are not keys.
    if (/^[a-z]+(?:[-_][a-z]+)+$/i.test(s)) continue;
    if (wordPath(text, m.index, s)) continue;
    // The dot in linear.app starts a new run at "app". Match only a complete issue path.
    if (
      /^app\/[a-z][a-z0-9-]{0,22}\/issue\/[A-Z]{1,10}-\d{1,10}(?:\/[a-z]{1,23}(?:-[a-z]{1,23})*)?$/.test(
        s
      ) &&
      /\blinear\.$/i.test(text.slice(Math.max(0, m.index - 8), m.index))
    )
      continue;
    const classes = Number(/[a-z]/.test(s)) + Number(/[A-Z]/.test(s)) + Number(/[0-9]/.test(s));
    if (classes < 2) continue;
    if (entropy(s) >= 3.5) return m.index;
  }
  return -1;
}

export function hasRandomString(text: string): boolean {
  return randomIndex(text) >= 0;
}

// Labels bind a value in prose, a config entry or a quoted field. URL components
// and file names have separate structural checks in the scanner.
const ASSIGNED =
  /\b(?:pass(?:word|wd)|passphrase|api[ _-]?key|(?:[\w-]+_)?(?:token|password|secret)|seed phrase|mnemonic|private key|(?:backup|recovery) codes?)["']?\s*(?:[:=]\s*|\bis\s+)(?:"[^"\n]+"|'[^'\n]+'|[^\s,;]+)/i;

/** Mask spans before a file is split into lines or a caller selects a range. */
export function maskCredentialSpans(text: string, marker: string): string {
  const mask = (value: string) => value.replace(/[^\n]+/g, () => marker);
  return text
    .replace(/-----BEGIN ([A-Z ]*PRIVATE KEY)-----[\s\S]*?(?:-----END \1-----|$)/g, mask)
    .replace(new RegExp(ASSIGNED.source + '[^\\n]*', 'gi'), mask);
}

export type CredentialMatch = {
  rule:
    'assignment' | 'key-shape' | 'random-string' | 'sign-in-code' | 'access-code' | 'key-location';
  index: number;
};

function structuredMatch(text: string): CredentialMatch | undefined {
  const assignment = text.search(ASSIGNED);
  if (assignment >= 0) return { rule: 'assignment', index: assignment };
  for (const re of KEY_SHAPES) {
    const index = text.search(re);
    if (index >= 0) return { rule: 'key-shape', index };
  }
}

/** A credential assignment, recognizable key or random key-shaped value. */
export function looksSecret(text: string): boolean {
  return hasCredentialValue(text) || hasRandomString(text);
}

/** Structured values, also safe to check in metadata that can contain long paths and IDs. */
export function hasCredentialValue(text: string): boolean {
  return !!structuredMatch(text);
}

// One-time codes, never kept. A message is one when it names a code and holds a code-shaped number
// (4 to 8 digits, "123 456", "G-123456"). Both are needed; the tests hold examples of each side.
const CODE_WORD = /\b(?:code|passcode|otp|pin)\b/i;
const CODE_SHAPE =
  /(?:(?<![\w$£€.,:/-])|(?<=\b(?:code|pin|otp|passcode):))(?:[A-Z]{1,4}-)?(?:\d{4,8}|\d{3}[ -]\d{3})(?![\w%/:-]|[.,]\d)/gi;
// "Use 482913 to sign in": no word "code", but the shape and the purpose say it.
const USE_TO_SIGN_IN =
  /\buse (?:[A-Z]{1,4}-)?\d{4,8} (?:to|as|for)\b[^.\n]{0,30}\b(?:log|sign|verify|confirm|authenticat)/i;

// A calendar year can also be a real PIN. Keep explicit labels and assignments
// even inside software discussions. Only discard unconnected calendar references.
const CODE_LABEL =
  /\b(?:passcode|otp|pin|(?:login|verification|security|access|one[ -]time|sign[ -]in|your|my|door|gate|alarm)\s+code)\b[^.!?\d]{0,35}$/i;
const CALENDAR_CONTEXT = /\b(?:in|since|during|until|through|by|from|of|for the)\s+$/i;
const CODE_YEAR = /\b(?:wrote|write|writing|source|reviewed|reviewing|shipped)\s+code\s+for\s+$/i;

function signInIndex(text: string): number {
  const t = text.replace(/[‘’]/g, "'");
  const use = t.search(USE_TO_SIGN_IN);
  if (use >= 0) return use;
  if (!CODE_WORD.test(t)) return -1;
  // Prefer a labelled value over an unrelated number earlier in a long transcript.
  let candidate = -1;
  for (const number of t.matchAll(CODE_SHAPE)) {
    const at = number.index;
    const before = t.slice(Math.max(0, at - 100), at);
    const end = at + number[0].length;
    const after = t.slice(end, end + 100);
    if (
      CODE_LABEL.test(before) ||
      /\bcode\s*(?:is|was|[:=#-])?\s*$/i.test(before) ||
      /^\s*(?:(?:is|was|as)\s+)?(?:(?:your|my|the)\s+)?(?:[\w-]+\s+)?(?:code|pin|passcode|otp)\b/i.test(
        after
      )
    )
      return at;
    if (
      /^(?:19|20)\d\d$/.test(number[0]) &&
      (CALENDAR_CONTEXT.test(before) || CODE_YEAR.test(before))
    )
      continue;
    if (candidate === -1) candidate = at;
  }
  return candidate;
}

/** A sign-in or verification code a service sent: never kept, whatever the switches say. */
export function looksLikeOneTimeCode(text: string): boolean {
  return signInIndex(text) >= 0;
}

// Codes that open a place (a gate, a door, an alarm, a key safe) and where a spare key is hidden.
// Kept on the Mac as the user's own facts; held at every exit while secrets are kept from the AI.
const ACCESS_PLACE =
  /\b(?:gate|door|garage|alarm|entry|access|building|lock ?box|key ?safe|keypad|padlock)\s*(?:code|pin|combo|combination|number|no\.?)\b[^\d\n]{0,20}#?\d{3,8}(?!\d)/i;
const PIN_NUMBER = /\b(?:pin|passcode)\b[^\d\n]{0,12}\d{4,8}(?!\d)/i;
const KEY_SPOT = [
  /\b(?:key ?safe|lock ?box)\b/i,
  /\b(?:spare|hidden)\s+keys?\b[^.\n]{0,24}?\b(?:below|inside|in|on top of|above|taped to|next to|beside|by)\s+(?:the|a|an|their|her|his|my|our|your)\s+(?!morning|afternoon|evening|weekend|week|end|meantime|way|time|next|same)\w/i
];
const KEY_PLACE =
  /\bkeys?\b[^.\n]{0,24}?\b(?:under|behind|beneath)\s+(?:the|a|an|their|her|his|my|our|your)\b/gi;
// Only exempt the adjective in a phrase such as "key ideas behind the campaign".
// Continue checking other key locations in the same submission.
const KEY_ADJECTIVE =
  /^key\s+(?:ideas?|scripts?|themes?|takeaways?|reasons?|points?|factors?|drivers?|messages?|insights?|people|decisions?|concepts?|features?|principles?|steps?|goals?|details?)\s+(?:under|behind|beneath)\b/i;

function accessMatch(text: string): CredentialMatch | undefined {
  for (const re of [ACCESS_PLACE, PIN_NUMBER]) {
    const index = text.search(re);
    if (index >= 0) return { rule: 'access-code', index };
  }
  for (const re of KEY_SPOT) {
    const index = text.search(re);
    if (index >= 0) return { rule: 'key-location', index };
  }
  for (const match of text.matchAll(KEY_PLACE)) {
    if (!KEY_ADJECTIVE.test(match[0])) return { rule: 'key-location', index: match.index };
  }
}

/** A line that gives a code to get in somewhere, or where a key is hidden. */
export function looksLikeAccessCode(text: string): boolean {
  return !!accessMatch(text);
}

/** The index is for the local editor. No matched words leave this module. */
export function credentialMatch(text: string): CredentialMatch | undefined {
  const structured = structuredMatch(text);
  if (structured) return structured;
  const random = randomIndex(text);
  if (random >= 0) return { rule: 'random-string', index: random };
  const access = accessMatch(text);
  if (access) return access;
  const code = signInIndex(text);
  if (code >= 0) return { rule: 'sign-in-code', index: code };
}
