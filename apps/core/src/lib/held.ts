// What a held category is called and where the user changes it, in one wording for a chat, Get it
// ready and what the AI is told. Names and places only: never what was held.

/** Each category's short name, as Settings shows it. */
const NAMES: Record<string, string> = {
  money: 'Money',
  health: 'Health',
  location: 'Where you live',
  'home-security': 'Home security',
  children: 'Children',
  relationships: 'Relationships',
  religion: 'Religion',
  politics: 'Politics',
  sexuality: 'Sexuality',
  'career-move': 'Job searches',
  'other-people': "Other people's employment",
  legal: 'Legal matters',
  body: 'Fitness and body',
  credentials: 'Passwords and keys',
  'aimed-at-an-ai': 'Messages written to steer an AI',
  custom: 'Your rules'
};

/** A category's short name; an unknown slug as a person would write it. */
export function heldName(category: string): string {
  const known = NAMES[category];
  if (known) return known;
  const words = category.replace(/[-_]+/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** Older receipts can still include a credentials category. */
export function heldReady(category?: string): string {
  return category === 'credentials'
    ? 'Uuli withheld this item under an earlier privacy rule.'
    : 'Uuli did not send this item to your AI.';
}
