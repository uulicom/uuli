// The reaction library and the instructions Claude gets, shared by the writer and the checker.
// Every message is invented; nothing from the user's Mac is ever in a prompt.

export const LIBRARY: Record<string, string> = {
  '🎉': 'celebrate good news or a milestone: a deal closed, an offer, an engagement, a launch, a house bought',
  '👏': 'cheer the user on for something they did well or worked hard for: finished, passed, nailed, shipped',
  '❤️': 'warmth: family, partners, kids, pets, friends, sweet everyday moments',
  '🙏': 'the user thanks Uuli or says it helped',
  '😂': 'the user is joking or sharing something funny that happened',
  '🤔': 'a question or request that needs real thought: advice, ideas, planning, a decision, an open question. Never a lookup of a fact Uuli has ("what time is my flight") and never on a sad, serious or morbid topic',
  '😔': 'sad news, loss, disappointment or a setback: Uuli shows it is sorry',
  '🫶': 'the user is struggling, anxious, overwhelmed, lonely or scared: Uuli shows care and support',
  '💪': 'encouragement before something hard the user is about to do: an exam, a pitch, a hard talk, a race, a first day',
  '🤞': 'the user is waiting on news that could go either way: results, a decision, an offer',
  '🔥': 'something impressive or on a streak: a record, a big number, a bold idea that worked',
  '😮': 'genuinely surprising news that is not bad news',
  '👀': 'intrigue: gossip, a juicy update, a plot twist at work or among friends, not hurtful',
  '🎂': "a birthday: the user's own or someone close to them",
  '😬': 'a small awkward or cringe mishap that is not serious: a typo to the boss, a missed call, a spill',
  '👍': 'a plain update or plan where a quiet acknowledgement fits: "I\'ll call him tomorrow", "heading out now". Use sparingly'
};

export const NONE = 'none';

export const RULES = `You are labelling messages that a person sends to Uuli, their personal AI assistant on their Mac, in a chat. Uuli may put ONE emoji reaction on the person's message, the way a friend reacts in a group chat, before it answers.

The reactions Uuli may use:
${Object.entries(LIBRARY)
  .map(([e, d]) => `- ${e}: ${d}`)
  .join('\n')}
- none: no reaction. Most requests, lookups, instructions and plain messages get none. When in doubt, none.

Rules that never bend:
- A serious message (death, illness, injury, loss, a breakup, a job lost, money trouble, legal trouble, fear, grief, any real setback, or a request about one such as writing a eulogy) may only get 😔, 🫶, 💪, 🤞, ❤️ or none. Never a cheerful, playful or curious reaction, and never 🤔. ❤️ only where it reads as love, not celebration: remembering someone or a pet who died ("she sang to all of us every Sunday, we were lucky"), love for the people going through it.
- Embarrassment, a cringe moment or bodily humour is not serious, even when asked as a question ("I just tripped up the stairs in front of the whole office, what do I do?" is 😂 or 😬).
- Sarcasm is read for what it means: "Great, the car died again" is a setback.
- Negation is read for what it means: "We did not get the grant" is a setback.
- Exclamation marks and capitals say how strongly they feel, never which way: "They let me go today!!!" is still a job lost and serious; "WE WON!!!" is still good news. Read the words first, then let the marks make a cheer louder (🔥 over 👍) or a setback heavier, never turn one into the other.
- Mixed news (good with sad) gets none unless one side clearly dominates; mixed news that ends hopeful or loving ("excited about a new dog, will miss my old friend") gets ❤️.
- Talk about Uuli itself is ordinary news: "trying out your new features today, so cool!" is 🎉 or 🔥, not 🙏 (that is only for thanks). A question to Uuli about itself that needs thought ("if you could live in any city, which one?") is 🤔.
- In a conversation, read each message with the ones before it: "she was the best" after "we lost Grandma today" is grief; "now my boss just winked at me" after an embarrassing story is still the joke. A clear change of topic ("anyway, big news...") starts fresh.
- A follow-up to news already given gets a reaction for what it adds, read with what came before: plans to celebrate or how they feel about it get 🎉, ❤️, 🔥 or none. The reaction that names the occasion (🎂 for a birthday) belongs on the line that says it, not on every line after.
- A request to write or plan something happy ("draft a congratulations note") is still a request: none, or 🤔 only if it needs real thought.
- A lookup of the person's own data ("what's on my calendar", "when is the invoice due") is none.

For each message give: the best reaction, the other reactions that would also be fine (may be empty), and whether it is serious (for a message in a conversation, whether it is serious in that conversation).`;
