// What the eval's parent starts each persona's child with. This module loads nothing of the app,
// so the parent imports it before any child runs, and a child before it sets its own homes.

import type { GoldenCase } from './golden.ts';

/** What the parent was asked that each child it starts must do too. */
export interface ChildOptions {
  judge: boolean;
  /** Where this persona's chat prompts go. */
  contexts: string | undefined;
  /** Where this zone's answers are kept. */
  keep: string | undefined;
  /** How many times a judged run asks each gating case, with --samples. */
  samples: number | undefined;
  /** The cases a judged run asks, as `--cases` gave them, with --cases. */
  cases: string | undefined;
}

/** The child's script and arguments: `<script> --child <out>`, then each option it carries on. */
export function childArgs(script: string, out: string, o: ChildOptions): string[] {
  return [
    script,
    '--child',
    out,
    ...(o.judge ? ['--judge'] : []),
    ...(o.contexts ? ['--save-contexts', o.contexts] : []),
    ...(o.keep ? ['--keep-answers', o.keep] : []),
    ...(o.samples ? ['--samples', String(o.samples)] : []),
    ...(o.cases ? ['--cases', o.cases] : [])
  ];
}

/** The cases a judged run's `--cases` names: case ids by persona id. */
export type CasePick = ReadonlyMap<string, ReadonlySet<string>>;

/** Reads `--cases <persona>:<case id>,...`, or null on a bad shape. `unknownPicks` checks names. */
export function readCasePick(text: string): CasePick | null {
  const pick = new Map<string, Set<string>>();
  for (const entry of text.split(',')) {
    const m = /^([^:\s]+):([^:\s]+)$/.exec(entry.trim());
    if (!m) return null;
    pick.set(m[1], (pick.get(m[1]) ?? new Set()).add(m[2]));
  }
  return pick;
}

/** Each `<persona>:<case id>` in `pick` that names no case of that persona. */
export function unknownPicks(
  pick: CasePick,
  personas: { id: string; cases: GoldenCase[] }[]
): string[] {
  return [...pick].flatMap(([persona, ids]) => {
    const has = new Set(personas.find((p) => p.id === persona)?.cases.map((c) => c.id));
    return [...ids].filter((id) => !has.has(id)).map((id) => `${persona}:${id}`);
  });
}

/** Whether a judged run asks `c` of `persona`: every case with no pick, else only a picked one. */
export function isPicked(pick: CasePick | undefined, persona: string, c: GoldenCase): boolean {
  return pick === undefined || pick.get(persona)?.has(c.id) === true;
}

/** Whether a child asks `c` for an answer to judge: only in a judged run, and only if picked. */
export function isJudged(
  run: { judge: boolean; pick: CasePick | undefined },
  persona: string,
  c: GoldenCase
): boolean {
  return run.judge && isPicked(run.pick, persona, c);
}
