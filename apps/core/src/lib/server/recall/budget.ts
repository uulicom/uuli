/**
 * Characters of recalled evidence per exit; an MCP tool uses `mcp`. Chat's is tuned on the memory
 * eval; the others are starting values.
 */
export const RECALL_BUDGET: Record<'chat' | 'panel' | 'make' | 'mcp', number> = {
  chat: 4_000,
  panel: 4_000,
  make: 6_000,
  mcp: 6_000
};

/** The exits that ask recall. */
type RecalledExit = keyof typeof RECALL_BUDGET;

/**
 * Characters of word-for-word passages each exit may send, on top of `RECALL_BUDGET`, so the full
 * text adds to the rest rather than crowding it out.
 */
export const PASSAGE_BUDGET: Record<RecalledExit, number> = {
  chat: 4_000,
  panel: 3_000,
  make: 4_000,
  mcp: 8_000
};

/** The passage budget for a recall purpose (`mcp:<tool>` uses `mcp`). */
export function passageBudget(purpose: string): number {
  const exit = purpose.startsWith('mcp:') ? 'mcp' : purpose;
  return exit in PASSAGE_BUDGET ? PASSAGE_BUDGET[exit as RecalledExit] : 0;
}

/**
 * Characters of what is coming up each exit may send for a question about a time ahead
 * (`ahead.ts`), on top of the rest, so the weekend's list items and messages do not crowd out what
 * recall sends for every question, or the other way round.
 */
export const AHEAD_BUDGET: Record<RecalledExit, number> = {
  chat: 5_000,
  panel: 3_000,
  make: 3_000,
  mcp: 6_000
};

/** The coming-up budget for a recall purpose (`mcp:<tool>` uses `mcp`). */
export function aheadBudget(purpose: string): number {
  const exit = purpose.startsWith('mcp:') ? 'mcp' : purpose;
  return exit in AHEAD_BUDGET ? AHEAD_BUDGET[exit as RecalledExit] : 0;
}

/**
 * Characters each exit may send for their list and a day ahead's calendar, on top of the rest, so
 * Uuli's claims and the nearest memory never crowd out what they owe and what is on. A chat's holds
 * about 30 open items at their usual length.
 */
export const LIST_BUDGET: Record<RecalledExit, number> = {
  chat: 6_000,
  panel: 3_000,
  make: 4_000,
  mcp: 6_000
};

/** The list budget for a recall purpose (`mcp:<tool>` uses `mcp`). */
export function listBudget(purpose: string): number {
  const exit = purpose.startsWith('mcp:') ? 'mcp' : purpose;
  return exit in LIST_BUDGET ? LIST_BUDGET[exit as RecalledExit] : 0;
}

/**
 * Characters each exit may send for what the user told Uuli, on top of the rest, so a fact they
 * told one chat reaches every later one. A chat's holds about 25 told lines at their usual length.
 */
export const TOLD_BUDGET: Record<RecalledExit, number> = {
  chat: 3_000,
  panel: 2_000,
  make: 3_000,
  mcp: 3_000
};

/** The told budget for a recall purpose (`mcp:<tool>` uses `mcp`). */
export function toldBudget(purpose: string): number {
  const exit = purpose.startsWith('mcp:') ? 'mcp' : purpose;
  return exit in TOLD_BUDGET ? TOLD_BUDGET[exit as RecalledExit] : 0;
}

/**
 * Characters each exit may send for the working set, what the last answer cited read again, on top
 * of the rest, so a follow-up always has what the answer before rested on, its messages word for
 * word included.
 */
export const WORKING_BUDGET: Record<RecalledExit, number> = {
  chat: 4_000,
  panel: 2_000,
  make: 3_000,
  mcp: 3_000
};

/** The working-set budget for a recall purpose (`mcp:<tool>` uses `mcp`). */
export function workingBudget(purpose: string): number {
  const exit = purpose.startsWith('mcp:') ? 'mcp' : purpose;
  return exit in WORKING_BUDGET ? WORKING_BUDGET[exit as RecalledExit] : 0;
}

/**
 * Characters each exit may send for the day or days a question asks about (`past.ts`), on top of
 * the rest, so a busy day hour by hour, its app time and its calendar fit beside what every
 * question gets.
 */
export const DAY_BUDGET: Record<RecalledExit, number> = {
  chat: 8_000,
  panel: 3_000,
  make: 3_000,
  mcp: 6_000
};

/** The day budget for a recall purpose (`mcp:<tool>` uses `mcp`). */
export function dayBudget(purpose: string): number {
  const exit = purpose.startsWith('mcp:') ? 'mcp' : purpose;
  return exit in DAY_BUDGET ? DAY_BUDGET[exit as RecalledExit] : 0;
}
