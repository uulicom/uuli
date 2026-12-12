// Holds one step of a refresh, a read, a scan or a save until the test lets it go, so a test can
// land a Forget or turn the study off between a check and the write after it. It loads
// `@uuli/memory` and `@uuli/models`, so a test imports it after setting its folders.
import { Memory } from '@uuli/memory';
import { useEmbedder } from '@uuli/models';
import type { WritingState } from '#lib/server/writing/state.ts';

type Embedder = NonNullable<Parameters<typeof useEmbedder>[0]>;

/** A held step: `held` settles when it is reached, `release` lets it go on. */
export type Hold = { held: Promise<void>; release: () => void };

function gate(): Hold & { reached: () => void; released: Promise<void> } {
  let reached!: () => void;
  let release!: () => void;
  const held = new Promise<void>((r) => (reached = r));
  const released = new Promise<void>((r) => (release = r));
  return { held, release, reached, released };
}

/**
 * Holds the first embedding of a text that includes `marker` until `release` is called. Every
 * call, the held one once released, is answered by `embed`.
 */
export function holdAt(marker: string, embed: Embedder): Hold {
  const g = gate();
  let holding = true;
  useEmbedder(async (texts, opts) => {
    if (holding && texts.some((t) => t.includes(marker))) {
      holding = false;
      g.reached();
      await g.released;
    }
    return embed(texts, opts);
  });
  return g;
}

type AsyncMethod = (...args: never[]) => Promise<unknown>;

/**
 * Holds the first call of `target[name]` whose arguments `when` picks, before it runs, until
 * `release` is called. Hold a method on a class's prototype when each caller gets its own
 * instance, as `memory()` hands out a new wrapper each call. `restore` puts the method back.
 */
export function holdMethod<K extends string, T extends Record<K, AsyncMethod>>(
  target: T,
  name: K,
  when: (...args: Parameters<T[K]>) => boolean
): Hold & { restore: () => void } {
  const original = target[name];
  const g = gate();
  let holding = true;
  const held = async function (this: unknown, ...args: Parameters<T[K]>) {
    if (holding && when(...args)) {
      holding = false;
      g.reached();
      await g.released;
    }
    return original.apply(this, args);
  };
  // It takes the arguments the original takes and returns what it returns, so it is one.
  target[name] = held as unknown as T[K];
  return { held: g.held, release: g.release, restore: () => (target[name] = original) };
}

/**
 * Holds the next save of the writing state that `when` picks, before it is written: the step
 * between reading the state and saving it. `memory()` hands out a new wrapper each call, so the
 * save is held on the class every wrapper shares.
 */
export const holdStateSave = (when: (state: WritingState) => boolean) =>
  // Only the writing state is saved under this key, so the value is one.
  holdMethod(
    Memory.prototype,
    'setSetting',
    (key, value) => key === 'writing-state' && when(value as WritingState)
  );
