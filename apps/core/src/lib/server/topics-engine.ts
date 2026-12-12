// The topic engine: `@uuli/topics`, clustering on this Mac.
import { findTopics } from '@uuli/topics';
import type { FindTopics } from './topics-stage.ts';

export async function loadFindTopics(): Promise<FindTopics | null> {
  return findTopics as FindTopics;
}
