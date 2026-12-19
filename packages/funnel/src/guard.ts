// The built-in guardrails and the keyword decision. `decide` (a scanned item)
// and `decideText` (plain text) return 'drop' for a never_store match, 'hide'
// for a never_say match, and 'keep' otherwise.
// The core adds semantic matching on top; this layer is plain keywords.
import type {
  GuardDecision,
  GuardInput,
  Guardrail,
  RawItem,
  SensitiveCategory
} from '@uuli/contract';
import { hasCredentialValue, looksSecret } from './util/secrets.ts';
import { STOP_WORDS } from './tokens.ts';

/**
 * The words behind the secrets check, the one built-in matched by its words. Every other built-in
 * is a topic the user's AI applies, never a word list (docs/decisions/2026-12-09_rules-are-topics-your-ai-applies.md).
 */
export const BUILTIN_KEYWORDS: Partial<Record<SensitiveCategory, string[]>> = {
  credentials: [
    'password',
    'passwords',
    'passwd',
    'secret',
    'secrets',
    'token',
    'apikey',
    'api_key',
    'api key',
    '.p8',
    '.pem',
    // No '.key': Keynote decks share it; `isCredentialFile` judges a .key file by its size.
    '.p12',
    '.pfx',
    'id_rsa',
    'id_ed25519',
    '.env',
    'backup codes',
    'recovery codes',
    '2fa',
    'credentials',
    'private key',
    'authkey',
    'keystore',
    'seed phrase',
    'mnemonic',
    '.kdbx',
    '1password'
  ]
};

const CATEGORY_LABEL: Record<SensitiveCategory, string> = {
  money: 'money and finances',
  health: 'health',
  location: 'where you live',
  'home-security': 'home security and cameras',
  children: 'children',
  relationships: 'relationships',
  religion: 'religion',
  politics: 'politics',
  sexuality: 'sexuality',
  'career-move': 'job search and career moves',
  'other-people': "other people's employment",
  legal: 'legal matters',
  body: 'fitness and body',
  credentials: 'passwords, keys and secrets'
};

/**
 * The categories on for a user who never switched them: only secrets, which hide no part of a
 * life. Every other topic is off until the user turns it on.
 */
export const BUILTIN_ON_BY_DEFAULT: ReadonlySet<SensitiveCategory> = new Set(['credentials']);

/** Whether a built-in is on for a user who has no switch saved for it. */
export const onByDefault = (rule: Guardrail): boolean =>
  !!rule.category && BUILTIN_ON_BY_DEFAULT.has(rule.category as SensitiveCategory);

/**
 * One never_say rule per sensitive category, as it holds when on. Whether it is on is the user's
 * saved switch, else `onByDefault`: read it through `rulesFor`, never from here.
 */
export const BUILTIN_GUARDRAILS: Guardrail[] = (
  Object.keys(CATEGORY_LABEL) as SensitiveCategory[]
).map((category) => ({
  id: `builtin:${category}`,
  kind: 'never_say',
  // The topic as the user's AI reads it; only the secrets check is matched by its words.
  phrase: CATEGORY_LABEL[category],
  category,
  builtin: true,
  enabled: true
}));

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * One keyword as a regex over lowercased text. Word boundaries are any
 * non-letter-or-digit, so "tax" matches "2025_tax_return" but not "syntax".
 * Words inside a keyword may be joined by space, "_", "-" or "." in the text.
 * A keyword starting with "." is a file extension.
 */
export function keywordPattern(keyword: string): RegExp {
  const k = keyword.trim().toLowerCase();
  if (k.startsWith('.')) return new RegExp(`${escapeRegex(k)}(?![a-z0-9])`);
  const parts = k.split(/[^a-z0-9]+/).filter(Boolean);
  const body = parts.map(escapeRegex).join('[\\s_.-]*');
  const last = parts[parts.length - 1] ?? '';
  // Plurals for real words only, so "hr" does not grow into "hrs".
  const plural = /^[a-z]{4,}$/.test(last) ? '(?:s|es)?' : '';
  return new RegExp(`(?<![a-z0-9])${body}${plural}(?![a-z0-9])`);
}

/**
 * Every searchable string on an item except its body, lowercased, one per line. String facts count
 * too: a package name or a site may sit only there.
 */
export function itemHaystack(item: RawItem): string {
  const facts = Object.values(item.facts ?? {}).filter((v): v is string => typeof v === 'string');
  return [item.label, item.key, item.text, ...(item.tokens ?? []), ...facts]
    .join('\n')
    .toLowerCase();
}

/**
 * A body indexed once as words and runs of up to four words, so each keyword is a set lookup.
 * Matches what `keywordPattern` would match on the same text.
 */
export class BodyIndex {
  readonly lower: string;
  private readonly grams = new Set<string>();

  constructor(body: string) {
    this.lower = body.toLowerCase();
    const words = this.lower.split(/[^a-z0-9]+/).filter(Boolean);
    for (let i = 0; i < words.length; i++) {
      let gram = '';
      for (let n = 0; n < 4 && i + n < words.length; n++) {
        gram = n === 0 ? words[i] : `${gram} ${words[i + n]}`;
        this.grams.add(gram);
        if (n > 0) this.grams.add(gram.replace(/ /g, ''));
      }
    }
  }

  has(keyword: string): boolean {
    const k = keyword.trim().toLowerCase();
    if (k.startsWith('.')) return keywordPattern(k).test(this.lower);
    const parts = k.split(/[^a-z0-9]+/).filter(Boolean);
    if (parts.length === 0) return false;
    const joined = parts.join(' ');
    if (this.grams.has(joined) || (parts.length > 1 && this.grams.has(parts.join('')))) return true;
    const last = parts[parts.length - 1];
    if (!/^[a-z]{4,}$/.test(last)) return false;
    return this.grams.has(`${joined}s`) || this.grams.has(`${joined}es`);
  }
}

const credentialNames = (BUILTIN_KEYWORDS.credentials ?? []).map(keywordPattern);

// A source identifier can name a credential file or vault. A path is not a random token.
const credentialSource = (text: string) =>
  credentialNames.some((re) => re.test(text.toLowerCase())) || hasCredentialValue(text);

/** A credential-bearing address component. */
export function namesSecret(text: string): boolean {
  return looksSecret(text) || credentialSource(text);
}

/** Words that carry no meaning in a question: `significantWords` leaves them out. */
const FILLER: ReadonlySet<string> = new Set([
  ...STOP_WORDS,
  'anything',
  'something',
  'stuff',
  'related',
  'never',
  'say',
  'mention',
  'store',
  'keep',
  'talk',
  'show',
  'tell',
  'don',
  'dont',
  'do',
  'please',
  'hide',
  'regarding',
  'involving',
  'either',
  // Whose a thing is says nothing about which thing: "his operation" is the operation.
  'his',
  'her',
  'hers',
  'him',
  'their',
  'theirs',
  'them',
  'our',
  'ours',
  'your',
  'yours',
  'its'
]);

/** The words of a user phrase that carry meaning, lowercased. */
export function significantWords(phrase: string): string[] {
  return [
    ...new Set(
      phrase
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((w) => w.length >= 2 && !FILLER.has(w))
    )
  ];
}

/**
 * The one decision loop both entry points share, so they cannot drift: the first never_store
 * match drops at once, else the first never_say match hides, else keep.
 */
function firstDecision(rules: Guardrail[], matches: (rule: Guardrail) => boolean): GuardDecision {
  let hide: Guardrail | undefined;
  for (const rule of rules) {
    if (rule.kind === 'never_say' && hide) continue;
    if (!matches(rule)) continue;
    if (rule.kind === 'never_store') {
      return { action: 'drop', category: rule.category ?? 'custom', guardrailId: rule.id };
    }
    hide = rule;
  }
  if (hide) return { action: 'hide', category: hide.category ?? 'custom', guardrailId: hide.id };
  return { action: 'keep' };
}

/**
 * 'drop' for a never_store match, 'hide' for a never_say match, 'keep' otherwise. Checks the
 * label, key, text, tokens, string facts and body. A file `isCredentialFile` flags matches the
 * built-in credentials rule. Hidden, not dropped, so the pipeline can count what it held back.
 */
export function decide(item: RawItem, rules: Guardrail[]): GuardDecision {
  const metadata = [
    item.key,
    ...(item.tokens ?? []),
    ...Object.values(item.facts ?? {}).filter((v): v is string => typeof v === 'string')
  ];
  return firstDecision(
    rules,
    (rule) =>
      rule.enabled &&
      rule.builtin &&
      rule.category === 'credentials' &&
      (isCredentialFile(item) ||
        metadata.some(credentialSource) ||
        [item.label, item.text, item.body].some((s) => s && hasCredentialValue(s)))
  );
}

/**
 * The same decision for plain text that is not a scanned item: a calendar title, a window title,
 * a message. The handles (a sender, a calendar, a folder) and the tokens (a topic's keywords) are
 * matched like the text. No body.
 */
export function decideText(input: GuardInput, rules: Guardrail[]): GuardDecision {
  return firstDecision(
    rules,
    (rule) =>
      rule.enabled &&
      rule.builtin &&
      rule.category === 'credentials' &&
      (hasCredentialValue(input.text) ||
        (input.handles ?? []).some(credentialSource) ||
        (input.tokens ?? []).some(hasCredentialValue))
  );
}

const CREDENTIAL_NAME =
  /(^|[^a-z0-9])(id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$|passwords?|passwd|secrets?|backup[ _.-]?codes|recovery[ _.-]?codes|credentials?|authkey_)/;
const KEY_EXTENSION = /\.(p8|pem|p12|pfx|kdbx|keystore|jks)$/;
const ENV_FILE = /\.(?:env|dev\.vars)(\.|$)/;

/**
 * True for a file name that looks like a private key or secrets file. A ".key" file counts only
 * when small, or of unknown size, since Keynote decks share the extension.
 */
export function credentialName(name: string, bytes?: number): boolean {
  const lower = name.toLowerCase();
  if (KEY_EXTENSION.test(lower) || ENV_FILE.test(lower) || CREDENTIAL_NAME.test(lower)) return true;
  if (lower.endsWith('.key')) return bytes === undefined || bytes < 16 * 1024;
  return false;
}

/** True for a 'file' item whose name looks like a private key or secrets file. */
export function isCredentialFile(item: RawItem): boolean {
  if (item.kind !== 'file') return false;
  const bytes = item.facts?.bytes;
  return credentialName(item.label, typeof bytes === 'number' ? bytes : undefined);
}
