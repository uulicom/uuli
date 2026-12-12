// What the ask reader reads in one chat line (docs/decisions/2026-12-09_uuli-reads-asks-on-the-mac-in-any-language.md):
// whether it asks its reader to do something, promises something, moves a plan or calls one off.
// Both labelling passes use these rules. Adding or changing a kind starts here.
//
// A line is labelled for what it does from its writer to its reader, whoever writes it. Who wrote
// it decides what Uuli keeps: someone's ask of the user, the user's own promise, and a move or a
// call-off from either.

export const KINDS = {
  ask: 'The line asks its reader to do something: send, bring, pay, call, book, check, fix, sign, fill in, pick up, come, reply with a decision or an answer they must find out ("let me know if Friday works"). A please, an order, "can you", "don\'t forget to", "need you to", "remember to". A notice that something waits for the reader ("your parcel is ready to collect", "your invoice is due Friday") is an ask. A question to chat or to learn something the reader already knows ("how was the trip?", "where are you?") is not. Asking to move a plan ("can we do Friday instead?") is an ask, not moved.',
  promise:
    'The writer commits to doing something themselves: "I\'ll send it tonight", "leave it with me", "on it, I\'ll bring the chairs", "I\'ll pay you back Friday". A yes with the thing to do in it ("sure, I\'ll grab the milk") is one. A bare yes ("ok", "sure", "will do") is not. A maybe ("I\'ll try", "might", "if I can", "probably") is not. A plan or state that is no task for anyone ("I\'ll be at work", "I\'m going to the gym") is not.',
  moved:
    'The line says a planned time, day or place has changed: moved, pushed, brought forward, rescheduled, "now at 3 not 2", "it\'s Saturday now". A move still being asked about is not one; a move agreed is ("Friday it is then").',
  called_off:
    'The line says a plan is off: cancelled, called off, not happening, postponed with no new time, "no need to come".'
} as const;
export type Kind = keyof typeof KINDS;
export const KIND_NAMES = Object.keys(KINDS) as Kind[];

/** Lines that look like a kind and are none: the reader must learn these as hard as the kinds. */
export const HARD_NONE = [
  'a question about the past ("did you send it?", "did the plumber come?")',
  'an ask someone else made, reported ("Mia asked me to bring wine", "Tom wants us to call him")',
  'words in quotes or a forwarded line ("she said \'can you pick me up\' lol")',
  'a joke or a rhetorical question ("can you believe this rain", "could this queue be any slower")',
  'a hedge or a maybe ("I might be able to swing by", "I\'ll try", "probably not")',
  'news and plans with no change ("the dinner is Saturday at 7", "I\'m at the dentist till 3")',
  'thanks, small talk and feelings',
  'a promo or a newsletter line ("Book now and save 20%")',
  'an ask that is already done ("thanks for sending it")',
  'a move or a cancel long gone and done with ("last month\'s match was moved and we won")'
];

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

export const RULES = `You label chat lines: messages between a person and the people in their life (family, friends, work, clients, school, services). Each line has "from": "them" (someone writing to the person) or "me" (the person writing to someone). Label what the line itself does, from its writer to its reader, whoever writes it.

kinds: none, one or more of:
${KIND_NAMES.map((k) => `- ${k}: ${KINDS[k]}`).join('\n')}

A line with none of these gets an empty list. These are none:
${HARD_NONE.map((h) => `- ${h}`).join('\n')}

Judge each line in its own language, slang and typos included. A line may hold two kinds ("I'll bring the cake, can you get candles?" is promise and ask).

Every person, place, company and detail is invented. Never use an em-dash.`;
