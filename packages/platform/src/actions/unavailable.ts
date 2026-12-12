// What an action answers when its feature does not work on this system: the
// reason from the capability table, so the app can show it, and nothing run.
import { capabilities, type FeatureId } from '../capabilities.ts';
import { os, type Os } from '../os.ts';

export interface Unavailable {
  unavailable: true;
  reason: string;
}

/** Null when feature `id` works on `o`; otherwise the answer to give instead of running. */
export function unavailable(id: FeatureId, o: Os = os): Unavailable | null {
  const feature = capabilities(o).features[id];
  return feature.available ? null : { unavailable: true, reason: feature.reason };
}

export function isUnavailable(value: unknown): value is Unavailable {
  return typeof value === 'object' && value !== null && (value as Unavailable).unavailable === true;
}
