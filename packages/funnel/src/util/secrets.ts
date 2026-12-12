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

/** A run of 24 or more key-like characters that mixes cases or digits and looks random. */
export function hasRandomString(text: string): boolean {
  for (const m of text.matchAll(/[A-Za-z0-9+/=_-]{24,}/g)) {
    const s = m[0];
    if (UUID.test(s) || GIT_HASH.test(s)) continue;
    // Words joined by dashes or underscores (a slug, a file name) are not keys.
    if (/^[a-z]+(?:[-_][a-z]+)+$/i.test(s)) continue;
    const classes = Number(/[a-z]/.test(s)) + Number(/[A-Z]/.test(s)) + Number(/[0-9]/.test(s));
    if (classes < 2) continue;
    if (entropy(s) >= 3.5) return true;
  }
  return false;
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

/** A credential assignment, recognizable key or random key-shaped value. */
export function looksSecret(text: string): boolean {
  return hasCredentialValue(text) || hasRandomString(text);
}

/** Structured values, also safe to check in metadata that can contain long paths and IDs. */
export function hasCredentialValue(text: string): boolean {
  return ASSIGNED.test(text) || KEY_SHAPES.some((re) => re.test(text));
}

// One-time codes, never kept. A message is one when it names a code and holds a code-shaped number
// (4 to 8 digits, "123 456", "G-123456"). Both are needed; the tests hold examples of each side.
const CODE_WORD = /\b(?:code|passcode|otp|pin)\b/i;
const CODE_SHAPE = /(?<![\w$£€.,:/-])(?:[A-Z]{1,4}-)?(?:\d{4,8}|\d{3}[ -]\d{3})(?![\w%/:-]|[.,]\d)/;
// "Use 482913 to sign in": no word "code", but the shape and the purpose say it.
const USE_TO_SIGN_IN =
  /\buse (?:[A-Z]{1,4}-)?\d{4,8} (?:to|as|for)\b[^.\n]{0,30}\b(?:log|sign|verify|confirm|authenticat)/i;

/** A sign-in or verification code a service sent: never kept, whatever the switches say. */
export function looksLikeOneTimeCode(text: string): boolean {
  const t = text.replace(/[‘’]/g, "'");
  if (USE_TO_SIGN_IN.test(t)) return true;
  return CODE_WORD.test(t) && CODE_SHAPE.test(t);
}

// Codes that open a place (a gate, a door, an alarm, a key safe) and where a spare key is hidden.
// Kept on the Mac as the user's own facts; held at every exit while secrets are kept from the AI.
const ACCESS_PLACE =
  /\b(?:gate|door|garage|alarm|entry|access|building|lock ?box|key ?safe|keypad|padlock)\s*(?:code|pin|combo|combination|number|no\.?)\b[^\d\n]{0,20}#?\d{3,8}(?!\d)/i;
const PIN_NUMBER = /\b(?:pin|passcode)\b[^\d\n]{0,12}\d{4,8}(?!\d)/i;
// A spare or hidden key counts only with a place beside it: "bring the spare key" is a job, not a spot.
const KEY_SPOT = [
  /\b(?:key ?safe|lock ?box)\b/i,
  /\bkeys?\b[^.\n]{0,24}?\b(?:under|behind|beneath)\s+(?:the|a|an|their|her|his|my|our|your)\b/i,
  /\b(?:spare|hidden)\s+keys?\b[^.\n]{0,24}?\b(?:below|inside|in|on top of|above|taped to|next to|beside|by)\s+(?:the|a|an|their|her|his|my|our|your)\s+(?!morning|afternoon|evening|weekend|week|end|meantime|way|time|next|same)\w/i
];

/** A line that gives a code to get in somewhere, or where a key is hidden. */
export function looksLikeAccessCode(text: string): boolean {
  return ACCESS_PLACE.test(text) || PIN_NUMBER.test(text) || KEY_SPOT.some((re) => re.test(text));
}
