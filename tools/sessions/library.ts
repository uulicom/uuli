// The moment kinds Uuli reads in a line a person typed to their AI, and the labelling rules both
// Claude passes use (docs/decisions/2026-11-27_uuli-learns-how-you-work-from-your-ai-sessions.md).
// A line can be more than one kind: "yes, but half as long" is an approval and format feedback.
// No kind at all means nothing to learn from that line.

export const KINDS = {
  correction:
    'says the AI got something wrong, or asks it to change what it did or proposed: wrong file, not what I meant, undo that, rename it, you missed a step, why did you delete that',
  choice:
    'picks between options or weighs one thing against another, often with a reason: go with B, the cheaper one, speed matters more than polish here, not worth the risk, skip that for now',
  constraint:
    'sets a rule or a limit meant to hold past this one reply: always, never, from now on, do not touch the billing code, keep it under 200 dollars, only use what we already have',
  approval:
    'accepts what the AI did or proposed: yes, go ahead, looks good, ship it, perfect, that works, including an approval that adds a change (then also correction or format)',
  learn:
    'asks to understand, not only to get a thing done: why does this happen, how does it work, explain, what is the difference, walk me through it, teach me',
  format:
    'says how a deliverable should look or read: shorter, a table, a diagram, plainer words, bullet points, the answer first, a friendlier tone, a PDF, one page'
} as const;

export type Kind = keyof typeof KINDS;
export const KIND_NAMES = Object.keys(KINDS) as Kind[];

export const RULES = `You label lines a person typed to their AI assistant while working with it. Each line may come with the end of what the AI said just before it ("before"); it is empty when that is not known.

Give each line every kind that fits, or none:
${KIND_NAMES.map((k) => `- ${k}: ${KINDS[k]}`).join('\n')}

Rules:
- Label what the person's own words do. Use "before" only to understand them: "the second one" after the AI offered two options is a choice; "yes" after "Shall I deploy?" is an approval.
- A new task with nothing else in it ("write a cover letter for this job") is none. So are a status question ("is the build done?"), a fact handed over ("the server is in Frankfurt"), thanks alone, small talk and a greeting.
- A task that carries a rule or a shape counts for those: "write it as a one-page PDF" is format; "draft the email, and never mention pricing in these" is constraint.
- "Why did you..." that complains is a correction, not learn. A question asked to understand is learn even when it is short ("why?").
- "No" is not always a correction: "no rush", "no, that is all" are none.
- A rule needs to reach past this one reply to be a constraint ("from now on", "always", "in this project", "never touch"). "Use tabs here" for one file is a correction or none. "Please", "can you" and "make sure you" in a one-off request do not make it a constraint.
- A bug report is a correction only when it says the AI's own work is wrong ("the button you added does nothing"). A new issue or a status check is none.
- Approval and correction together is common: "yes, but rename it first".
- Sarcasm counts by what it means: "great, another 600-line file" is a correction and format feedback.
- Do not guess beyond the words. When unsure between a kind and none, choose none.`;
