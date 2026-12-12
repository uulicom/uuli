// How Uuli's chat and a connected agent choose and follow evidence.
export const LOOKUP_RULE =
  'Start with the most direct evidence. When you need independent lookups, request them together. Follow a lead only when an earlier result is needed or the evidence is unclear. Answer once the evidence settles the question.';

export const SEARCH_CONTEXT =
  'Search for a specific fact about the user, a person, a project or something they saved, saw or said. Use the names, filenames or words you know.';

export const READ_CONTEXT =
  'Open a passage from a search result when you need its exact words or the surrounding context. Give its passage: id.';

export const OUTGOING_LOOKUP =
  'Before drafting or revising anything another person will see, call my_rules to check what the user shares with that audience, even when the user supplied all the facts.';

export const AGENT_CONTEXT = `With Uuli connected, consult its tools for the user’s context.
${OUTGOING_LOOKUP} Apply any rule for that audience by meaning. Ask the user if its audience is unclear.
For other tasks, look up personal context when it would change the answer. For a personal fact, start with search_thoughts. For a day recap, use my_day for the timeline and search_thoughts with that day for what people discussed or asked. You can request both together. For activity counts or timing alone use my_day. Use who_am_i for an overview and my_list for open commitments. Answer general questions directly.`;
