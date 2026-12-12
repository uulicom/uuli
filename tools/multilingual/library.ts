// What the question heads read in a message the user sends Uuli (2026-12-04,
// docs/decisions/2026-12-04_uuli-reads-every-language.md): the answer's shape, whether it asks the
// AI to act with the user's tools, and the time it names. Both labelling passes use these rules.
// Adding or changing a label starts here.

export const SHAPES = {
  talk: 'A greeting, a feeling, news or small talk: no question that needs facts ("morning!", "ugh, long day", "we got the house!").',
  answer:
    'A question with one answer: a fact, a yes or no, a name, a number, a when ("who is Robin?", "did Sam reply?", "when is the dentist?").',
  agenda:
    'What is on, due or planned in a time ahead: today, tonight, tomorrow, this weekend, a weekday, next week, coming up ("what do I have this weekend?", "anything tomorrow?").',
  list: 'Several items wanted, not tied to one time ahead: what is open, owed, unanswered, a top 10, who or which ones ("what do I owe people?", "my top 5 artists", "which emails need a reply?").',
  steps:
    'How to do something, step by step ("how do I export my data?", "walk me through setting up the printer").',
  decision:
    'Help choosing or judging: should I, which is better, is it worth it, what would you do ("should I take the Lisbon job?", "Figma or Sketch for this?").',
  summary:
    'Catch me up on one thing: a thread, a conversation, a document, a project, a person lately ("catch me up on the thread with Dana", "what did Marco say about the pricing?").',
  story:
    'Tell what happened over a time gone by, in order: my day, yesterday, last week ("how was my day?", "what did I get done this week?").',
  do: 'Asks Uuli or the AI to do something in the world: send, add, book, move, remind, reply, cancel, mark done ("add the dentist visit to my calendar", "remind me to call Mom at 6", "reply to Priya that Friday works").',
  draft:
    'Asks for writing in the user\'s voice to send or post, which Uuli will not send itself: a reply, an email, a post, a toast ("write a reply to Dana saying yes", "draft a LinkedIn post about the launch").'
} as const;
export type Shape = keyof typeof SHAPES;
export const SHAPE_NAMES = Object.keys(SHAPES) as Shape[];

export const ACT =
  'act is true when the user\'s own words ask the AI to do or look something up with their connected services: send, email, add, book, schedule, move, cancel, delete, reply, invite, buy, pay, or check, search, find or look in their email, calendar, files, drive, tasks or the web. A question answered from what Uuli already knows is false ("what do I have this weekend?", "who is Robin?"). A draft to copy is false; "draft it and send it" is true. A reminder at a time ("remind me to call Mom at 6") is true: it sets something in their tasks or reminders. Asking Uuli to remember or note a fact ("remember that Kit is allergic to nuts") is false.';

export const WHEN = {
  none: 'No time named, or one only in passing.',
  past: 'A time gone by: yesterday, last night, last week, lately, recently, in March (gone), two days ago.',
  today: 'Today, the rest of today, this morning or afternoon still to come.',
  tonight: 'Tonight, this evening.',
  tomorrow: 'Tomorrow (and tomorrow morning, tomorrow night).',
  this_weekend: 'This weekend, the weekend, Saturday and Sunday together.',
  next_weekend: 'Next weekend.',
  this_week: 'The rest of this week.',
  next_week: 'Next week.',
  monday: 'A named Monday ahead.',
  tuesday: 'A named Tuesday ahead.',
  wednesday: 'A named Wednesday ahead.',
  thursday: 'A named Thursday ahead.',
  friday: 'A named Friday ahead.',
  saturday: 'A named Saturday ahead (on its own, not the weekend).',
  sunday: 'A named Sunday ahead (on its own, not the weekend).',
  coming_days: 'Coming up, soon, the next few days, upcoming, this month ahead.',
  a_date: 'A specific date or month ahead ("on the 14th", "in March", "December 20").'
} as const;
export type When = keyof typeof WHEN;
export const WHEN_NAMES = Object.keys(WHEN) as When[];

export const LANGUAGES = {
  en: 'English',
  es: 'Spanish',
  fr: 'French',
  de: 'German',
  pt: 'Portuguese (Brazil or Portugal)',
  it: 'Italian',
  ja: 'Japanese',
  zh: 'Chinese (simplified)'
} as const;
export type Language = keyof typeof LANGUAGES;

export const RULES = `You label messages a person sends to Uuli, their personal assistant on their own computer. Uuli knows their messages, calendar, list of asks and promises, files, browsing and their day. Each message gets three labels.

shape: how the answer should be laid out. Exactly one of:
${SHAPE_NAMES.map((s) => `- ${s}: ${SHAPES[s]}`).join('\n')}
Pick by what the person wants back, not by the words: "can you tell me what's on Saturday" is agenda; "what's the weather Saturday" is answer; "remind me Saturday" is do. A message that both asks and chats goes by the ask.

act: true or false. ${ACT}

when: the time the message is about. Exactly one of:
${WHEN_NAMES.map((w) => `- ${w}: ${WHEN[w]}`).join('\n')}
A time that only says when to do something ("remind me tomorrow") still counts. Judge each message in its own language.

language: the message's language as a two-letter code.

Every person, place, company and detail is invented. Never use an em-dash.`;
