// How an answer is laid out. The AI reads the message and picks the layout from one block,
// `LAYOUT_RULE`, in any language; no code reads the message to choose it
// (docs/decisions/2026-12-09_the-ai-asks-for-a-day-by-its-date.md).

export type Shape =
  | 'talk'
  | 'answer'
  | 'agenda'
  | 'list'
  | 'steps'
  | 'decision'
  | 'summary'
  | 'story'
  | 'do'
  | 'draft';

export const SHAPE_RULES: Record<Shape, string> = {
  talk: 'Reply in one or two warm, short sentences, in kind.',
  answer:
    'Give the answer in the first sentence, then at most two short sentences more if they help.',
  agenda:
    'Lay it out by day, in time order, from the first day of the time asked about: today when that time has already begun ("my week" asked on a Tuesday starts with today), never the first day a message names, and no day in between left out. Each day is a bold line of its own ("**Tonight (Fri)**", "**Saturday**"). Under it, one bullet per thing: the time first (or "All day"), what it is, then what they owe on it in a few words (who asked, whether they replied). A day with nothing on says so in one bullet. Before the days, at most one short line, only if something needs their attention first. Use only what memory holds and what their calendars show; never add an item.',
  list: 'Give a numbered list, most important first, one item per line in a few words. At most one short line before it.',
  steps:
    'Give numbered steps, one action per step, with the exact click, menu or command in the step. Say what they should see when a step works, if it is not obvious.',
  decision:
    'Give your recommendation in the first sentence. Then, as bullets, the two or three options or reasons that decide it, each with its trade-off in a few words.',
  summary:
    'Give the point in one sentence. Then up to five bullets of what matters, in order. End with what needs them, if anything.',
  story:
    'Tell it as a short story in time order, in a few sentences: what they were doing, not which apps were open. For a whole day, a short paragraph or a few bullets per part of the day, then the day in one sentence. Then name anything left open.',
  do: 'Say plainly what you did, or what you would do and what you need from them, in one or two sentences with names, dates and times.',
  draft: 'Write the draft itself.'
};

/**
 * How to lay out any answer, in one block the AI reads every turn: it decides what the message
 * asks for, in any language, and picks the layout. Small talk, a feeling and a day told as a story
 * are in the chat's own system text already.
 */
export const LAYOUT_RULE = [
  'Pick the layout from what their message asks for:',
  `- A question: ${SHAPE_RULES.answer}`,
  `- What is on, or a plan, for a time: ${SHAPE_RULES.agenda}`,
  `- Several things to rank or remember: ${SHAPE_RULES.list}`,
  `- How to do something: ${SHAPE_RULES.steps}`,
  `- A choice they are weighing: ${SHAPE_RULES.decision} Name what each option clashes with in their list, day and what matters to them, and say the choice is theirs. Never say anything was sent, agreed or decided for them.`,
  `- A summary: ${SHAPE_RULES.summary}`,
  `- A change they ask for or tell you: ${SHAPE_RULES.do}`
].join('\n');
