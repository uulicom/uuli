import { detached } from '../runtime.ts';
// Runs Uuli's abilities on their own clock and keeps their notes. Not the watcher's clock: an
// ability reads only Uuli's own list, so it runs during a breather too.
import { dueFrom, type Ability, type ListItem } from '@uuli/contract';
import { memory } from '@uuli/memory';
import { listRows } from '../truth/list.ts';
import type { Keeper } from '../watch/keepers.ts';

/**
 * Every ability Uuli has; empty, since the order marks what is due when read. The runner,
 * `Ability` and `/api/notes` stay as the place a plugin's ability fits.
 */
export const ABILITIES: Ability[] = [];

/** The contract's view of a keeper. Abilities never import the core, so the mapping lives here. */
export function listItem(k: Keeper): ListItem {
  return {
    id: k.id,
    kind: k.kind,
    title: k.title,
    who: k.who,
    due: dueFrom(k.due, k.due_day),
    committed: k.committed,
    catchup: k.catchup,
    quietUntil: k.quiet_until === null ? null : new Date(k.quiet_until).toISOString(),
    titleBy: k.title_by
  };
}

/** Runs each ability once and replaces its notes. One that throws keeps the notes it had. */
export async function runAbilities(now = new Date(), only: Ability[] = ABILITIES): Promise<void> {
  const mem = await memory();
  // The open list as the truth layer holds it.
  const list = async () => (await listRows({ status: 'open' }, { now })).map(listItem);
  for (const ability of only) {
    try {
      await mem.setNotes(ability.id, await ability.run({ now, list }));
    } catch (e) {
      console.error(`uuli: ability ${ability.id} failed`, e);
    }
  }
}

/** Runs the abilities after a list change. A failure is logged; the next tick puts it right. */
export async function rerunAbilities(): Promise<void> {
  await runAbilities(new Date()).catch((e: unknown) =>
    console.error('uuli: abilities could not run after a list change', e)
  );
}

const FIRST_RUN_MS = 10_000;

const g = globalThis as unknown as {
  uuliAbilities?: {
    clocks?: ReturnType<typeof setInterval>[];
    tick?: (id: string) => void;
  };
};

/**
 * Starts each ability's clock once per process. Clocks call through `g.uuliAbilities.tick`, which
 * each module load replaces, so code changed under `vite dev` runs on the next tick.
 */
export function startAbilities() {
  g.uuliAbilities ??= {};
  g.uuliAbilities.tick = (id) =>
    !detached() &&
    void runAbilities(
      new Date(),
      ABILITIES.filter((a) => a.id === id)
    ).catch((e: unknown) => console.error('uuli: abilities could not run', e));
  if (g.uuliAbilities.clocks) return;
  g.uuliAbilities.clocks = ABILITIES.map((ability) =>
    setInterval(() => g.uuliAbilities?.tick?.(ability.id), ability.runs.everyMinutes * 60_000)
  );
  setTimeout(() => {
    for (const ability of ABILITIES) g.uuliAbilities?.tick?.(ability.id);
  }, FIRST_RUN_MS);
}
