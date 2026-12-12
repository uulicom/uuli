// Deleting what is already stored: `purgeByRules` takes out what the door let in before a rule
// existed, judged by the door on today's rules; and the development reset. Both take the turns of
// every write they could race.
import type { Source } from '@uuli/contract';
import { memory } from '@uuli/memory';
import { doorDecision } from './core/door.ts';
import { forgetRuns } from './pipeline.ts';
import { applyRules } from './processors/items.ts';
import { inLogTurn } from './processors/run.ts';
import { forgetOwnerNames } from './owner.ts';
import { purgeTruth } from './truth/sweep.ts';
import { inWritingTurn } from './writing/state.ts';
import { YOU } from './you.ts';
import { clearTraces } from './chat/debug.ts';

/** How many stored things a purge took, by place. */
export interface Purged {
  events: number;
  moments: number;
  appHistory: number;
  /** Learned lines and Uuli's findings the rules now name (`applyRules`). */
  removedLines: number;
  /** Claims, calendar occurrences ahead and built text the rules now name (`purgeTruth`). */
  truth: number;
}

/** The log is read in pages of this many events, so a long log is never held whole. */
const PAGE = 2_000;

// A scan writes each item's events with its `itemId`; a clock or live reader never does, and one
// id can name both (the messages scan and the messages reader), so the body tells them apart.
const SCANNED: { runs: Source['runs'] } = { runs: 'scan' };
const LIVE: { runs: Source['runs'] } = { runs: 'live' };

/** A drop by one of the rules, not by the secret or code check alone. */
const ruled = (d: ReturnType<typeof doorDecision>): boolean =>
  d.action === 'drop' && d.guardrailId !== undefined;

/**
 * Deletes every log event, moment and app history row a rule would now drop, and the truth
 * layer's rows it names, then runs `applyRules` for nodes, topics and Uuli's findings. Keyword rules only: a meaning match hides, never
 * deletes. Nothing goes for the secret or code check alone (`forgetOneTimeCodes` is the code
 * purge). The `you` source and chats are never touched. In the log's turn, so no read writes a
 * purged event back.
 */
export async function purgeByRules(): Promise<Purged> {
  const mem = await memory();
  const taken = await inLogTurn(async () => {
    const stored = await mem.guardrails();

    const events: string[] = [];
    for (let afterSeq = 0; ;) {
      const page = await mem.events({ afterSeq, limit: PAGE });
      if (page.length === 0) break;
      afterSeq = page[page.length - 1].seq;
      for (const e of page) {
        if (e.source === YOU.id) continue;
        if (ruled(doorDecision(e, 'itemId' in e.body ? SCANNED : LIVE, stored))) events.push(e.id);
      }
    }

    // A moment and an app history row are the day's, so they pass the day's rules, as text.
    const moments = (
      await mem.db.query<{
        id: string;
        kind: string;
        title: string;
        detail: string | null;
        who: string | null;
        app: string | null;
        conversation: string | null;
      }>(`select id, kind, title, detail, who, app, conversation from moments`)
    ).rows
      .filter(({ kind, title, detail, who, app, conversation }) =>
        ruled(
          doorDecision(
            { body: { title, detail, who, app, conversation }, handles: [], kind },
            LIVE,
            stored
          )
        )
      )
      .map((m) => m.id);
    const appHistory = (
      await mem.db.query<{ id: string; app: string; bundle: string }>(
        `select id, app, bundle from app_history`
      )
    ).rows
      .filter(({ app, bundle }) =>
        ruled(doorDecision({ body: { app, bundle }, handles: [], kind: 'focus' }, LIVE, stored))
      )
      .map((a) => a.id);

    return mem.purgeRows({ events, moments, appHistory });
  });
  // Learned lines first, so each goes with the events that hold the user's words.
  const { removedLines } = await applyRules();
  const stored = await mem.guardrails();
  const truth = await purgeTruth((body, kind) =>
    ruled(doorDecision({ body, handles: [], kind }, LIVE, stored))
  );
  return { ...taken, removedLines, truth };
}

/**
 * The development reset: forgets everything gathered and the runs this process remembers, in the
 * writing and log turns so nothing in flight writes it back. Returns how many nodes went.
 */
export async function resetForTrial(): Promise<number> {
  const mem = await memory();
  const removed = await inWritingTurn(() => inLogTurn(() => mem.resetGathered()));
  forgetRuns();
  // The reveals are gone, so the user's names kept from the last one go too.
  forgetOwnerNames();
  // The chat debug traces hold prompts built from what was gathered.
  await clearTraces();
  return removed;
}
