// The one line for every place that needs the person's AI when none is picked. It names where the
// AI is picked: Settings, under AI providers, where "Uuli answers with" sets it. No Svelte and no
// server code, so the server's answers and the pages import the same words.

/**
 * The line in parts, so the dashboard window can make "Settings" a link to that section. The parts
 * are the words themselves, so a later reword cannot drop the link without anyone noticing.
 */
export const NO_AI_LINE = {
  before: 'Uuli has no AI to use yet. Pick one in ',
  text: 'Settings',
  after: ', under AI providers.',
  href: '/settings#connect',
  sampleText: 'AI is off in the garden sample. Open regular Uuli to choose a provider.'
};

/** The same line as plain text: what the server answers, and what the floating panel shows. */
export const NO_AI = NO_AI_LINE.before + NO_AI_LINE.text + NO_AI_LINE.after;

/** Take a person who chose local-only use straight to that choice, without changing it. */
export const PRIVATE_AI_LINE = {
  before: 'AI is off in Private mode. ',
  text: 'Review settings',
  after: '.',
  href: '/settings#private-mode'
};

/** The chat and folder menus send a person to the same setting before they make a chat. */
export function chatSetupAction(setup?: 'private-mode' | 'connect') {
  if (!setup) return undefined;
  return setup === 'private-mode'
    ? { label: 'Review Private mode', href: PRIVATE_AI_LINE.href }
    : { label: 'Choose an AI for chat', href: '/settings#primary' };
}

/** Where a person can review the limit on an AI profile. */
export type TextLimit = 'private-mode' | 'full-text' | 'profile-access';
