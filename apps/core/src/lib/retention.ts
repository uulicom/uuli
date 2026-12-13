/** How long to keep searchable source text. Zero means until forgotten. */
export const TEXT_SOURCES = {
  messages: 'Messages',
  mail: 'Mail',
  files: 'Documents and captions',
  agents: 'AI prompts',
  git: 'Commit messages',
  browser: 'Browser history',
  web: 'Pages opened in chat'
} as const;
export const AGE_CHOICES = [0, 7, 30, 90, 365];
export type TextSource = keyof typeof TEXT_SOURCES;
export type Limits = Partial<Record<TextSource, number>>;
export function validLimit(source: unknown, days: unknown): source is TextSource {
  return (
    typeof source === 'string' &&
    Object.hasOwn(TEXT_SOURCES, source) &&
    typeof days === 'number' &&
    AGE_CHOICES.includes(days)
  );
}
