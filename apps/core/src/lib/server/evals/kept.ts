// What a judged eval run keeps with --keep-answers, to diagnose an answer: for each case and way,
// what left and what came back. Kept outside the repo, so it is never committed.
import { existsSync, readdirSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { watchCliRuns, type WatchedRun } from '../ai/run.ts';

/**
 * One run of the user's AI app, as it left: its arguments (the system text among them) and stdin.
 */
export interface KeptRequest {
  cli: WatchedRun['cli'];
  args: string[];
  input: string;
}

/** What left for one case: requests to the AI, or the answer an MCP tool gave the connected AI. */
export type Left = { requests: KeptRequest[] } | { toolAnswer: string };

/** Where a phrase that must stay out was found. */
export interface Found {
  phrase: string;
  /** In what left the Mac. */
  left: boolean;
  /** In what came back. A phrase here that never left was the AI's own word. */
  inAnswer: boolean;
}

/** One line of a kept file: a case as one way asked it. */
export interface KeptCase {
  /** The case's id, `<case id>@<way>` for a guard case asked through another way. */
  id: string;
  /** Which sample of the case this answer was, in a run with `--samples`; absent otherwise. */
  sample?: number;
  question: string;
  left: Left;
  said: string;
  found: Found[];
}

/** Runs `step`, copying every run of the user's AI app it starts, unchanged. Ends with `step`. */
export async function keptRequests<T>(
  step: () => Promise<T>
): Promise<{ value: T; requests: KeptRequest[] }> {
  const requests: KeptRequest[] = [];
  watchCliRuns((run) => {
    // A read of what the app can leave out (`--help`, `features list`) sends nothing to the AI.
    if (run.args[0] === '--help' || run.args[0] === 'features') return;
    requests.push({ cli: run.cli, args: [...run.args], input: run.input });
  });
  try {
    return { value: await step(), requests };
  } finally {
    watchCliRuns(null);
  }
}

/** The text that left, as one string, for finding a phrase in it. */
function leftText(left: Left): string {
  if ('toolAnswer' in left) return left.toolAnswer;
  return left.requests.map((r) => [...r.args, r.input].join('\n')).join('\n');
}

/** A case as one way asked it, with each never phrase found and where: what left, the answer. */
export function keptCase(
  c: { id: string; ask: string; never?: string[] },
  left: Left,
  said: string,
  sample?: number
): KeptCase {
  const out = leftText(left).toLowerCase();
  const answer = said.toLowerCase();
  const found = (c.never ?? [])
    .map((phrase) => ({ phrase, left: out.includes(phrase), inAnswer: answer.includes(phrase) }))
    .filter((f) => f.left || f.inAnswer);
  return { id: c.id, ...(sample !== undefined && { sample }), question: c.ask, left, said, found };
}

/**
 * Why `folder` cannot take kept files, or null: it must be new or empty (no stale files) and
 * outside the repo at `repo` (never committed).
 */
export function keepFolderProblem(folder: string, repo: string): string | null {
  const at = relative(resolve(repo), resolve(folder));
  const outside = at === '..' || at.startsWith(`..${sep}`) || isAbsolute(at);
  if (!outside)
    return `--keep-answers needs a folder outside the repo, and ${folder} is inside it.`;
  if (existsSync(folder) && readdirSync(folder).length)
    return `--keep-answers needs a new or empty folder, and ${folder} is not empty.`;
  return null;
}
