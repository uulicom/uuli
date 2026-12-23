// The one line for every place that needs the person's AI when none is picked. It names where the
// AI is picked: Settings, under AI providers. No Svelte and no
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
