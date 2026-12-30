// Acknowledgements for local controls that otherwise disappear. Grants are recorded at their
// own server endpoints. No text from a prompt, rule, correction or model goes in a notice.
export const notices = {
  feedback: 'You saved feedback about your writing style.',
  corrected: 'You saved a correction to this answer.',
  completed: 'You marked the task done.',
  confirmed: 'You confirmed a memory.',
  rejected: 'You corrected a memory.',
  restored: 'You undid a memory decision.',
  calendarNo: 'You declined the calendar change.',
  calendarUndo: 'You undid the calendar change.',
  taskNo: 'You declined the suggested change.',
  pageNo: 'You declined to open the page.',
  ruleKept: 'You saved a privacy rule.',
  ruleChanged: 'You updated a privacy rule.',
  ruleRemoved: 'You removed a privacy rule.',
  ruleNo: 'You declined the suggested rule change.',
  ruleEditUndo: 'You undid an edit to a privacy rule.',
  ruleUndo: 'You undid a rule change.',
  stepsDismissed: 'You dismissed the suggested safety steps.',
  stepAdded: 'You added a safety step to Tasks.',
  stepRemoved: 'You removed a safety step from Tasks.',
  readingOn: 'You turned on reading aloud for this chat.',
  readingOff: 'You turned off reading aloud for this chat.'
} as const;
export type Notice = keyof typeof notices;
