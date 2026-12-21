import type {
  GuardDecision,
  GuardInput,
  Guardrail,
  RawItem,
  SensitiveCategory
} from '@uuli/contract';
import { STOP_WORDS } from './tokens.ts';

const CATEGORY_LABEL: Record<Exclude<SensitiveCategory, 'credentials'>, string> = {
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
  body: 'fitness and body'
};

export const BUILTIN_ON_BY_DEFAULT: ReadonlySet<SensitiveCategory> = new Set();

/** Whether a built-in is on for a user who has no switch saved for it. */
export const onByDefault = (rule: Guardrail): boolean =>
  !!rule.category && BUILTIN_ON_BY_DEFAULT.has(rule.category as SensitiveCategory);

/**
 * One never_say rule per sensitive category, as it holds when on. Whether it is on is the user's
 * saved switch, else `onByDefault`: read it through `rulesFor`, never from here.
 */
export const BUILTIN_GUARDRAILS: Guardrail[] = (
  Object.keys(CATEGORY_LABEL) as (keyof typeof CATEGORY_LABEL)[]
).map((category) => ({
  id: `builtin:${category}`,
  kind: 'never_say',
  phrase: CATEGORY_LABEL[category],
  category,
  builtin: true,
  enabled: true
}));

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

// Only an explicit file boundary can prevent collection here. Text topics are
// instructions for the selected AI, including when an older profile has saved rules.
export function decide(item: RawItem, _rules: Guardrail[]): GuardDecision {
  return isCredentialFile(item) ? { action: 'drop', category: 'credentials' } : { action: 'keep' };
}

export function decideText(_input: GuardInput, _rules: Guardrail[]): GuardDecision {
  return { action: 'keep' };
}

const SSH_KEY = /^id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/;
const KEY_EXTENSION = /\.(p8|pem|p12|pfx|kdbx|keystore|jks)$/;
const ENV_FILE = /\.(?:env|dev\.vars)(\.|$)/;

/**
 * True for a file name that looks like a protected key or environment file. A ".key" file counts only
 * when small, or of unknown size, since Keynote decks share the extension.
 */
export function credentialName(name: string, bytes?: number): boolean {
  const lower = name.toLowerCase();
  if (KEY_EXTENSION.test(lower) || ENV_FILE.test(lower) || SSH_KEY.test(lower)) return true;
  if (lower.endsWith('.key')) return bytes === undefined || bytes < 16 * 1024;
  return false;
}

/** True for a 'file' item whose name looks like a protected key or environment file. */
export function isCredentialFile(item: RawItem): boolean {
  if (item.kind !== 'file') return false;
  const bytes = item.facts?.bytes;
  return credentialName(item.label, typeof bytes === 'number' ? bytes : undefined);
}
