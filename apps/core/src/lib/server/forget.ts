// Forget, per source: what Uuli read from one source and everything worked out from it alone.
// No Undo. What the user made stays (chats, list, corrections). A reader with a cursor keeps it,
// so only new data comes back and a breather's messages are never read later. Row text after a
// Forget: `FORGOTTEN` in `lib/settings/forget-label.ts`.
import type { SourceKind } from '@uuli/contract';
import { itemId, type OwnSource } from '@uuli/funnel';
import { memory, type ForgotFromSource } from '@uuli/memory';
import { NO_HOME, readHome } from './homes.ts';
import { PROCESSORS } from './processors/index.ts';
import { projectItems } from './processors/items.ts';
import { people } from './processors/people.ts';
import { inLogTurn, resetProcessor, runProcessors } from './processors/run.ts';
import { projectThings } from './processors/things.ts';
import { countForget, inMirrorTurn, inRunTurn } from './run-turn.ts';
import { calendarSource } from './sources/calendar.ts';
import { forgetChatReads } from './sources/chat-reads.ts';
import { clearTraces } from './chat/debug.ts';
import { noteGaps } from './sources/gaps.ts';
import {
  forgetFirstRead,
  forgetLastRead,
  forgetWindowRead,
  type WindowSource
} from './sources/read.ts';
import { inWritingTurn, saveState, writingState } from './writing/state.ts';

/** The scan kind that owns each kind of the user's own writing, so Forget takes it too. */
export const WRITING_KIND: Record<OwnSource, SourceKind> = {
  messages: 'messages',
  mail: 'mail',
  commits: 'git',
  documents: 'files',
  videos: 'files',
  prompts: 'agents'
};

/** The window source of each scan kind that has one, whose last-read count Forget clears. */
export const WINDOW_SOURCE: Partial<Record<SourceKind, WindowSource>> = {
  calendar: calendarSource
};

/** The sources a topic node names, read as `topicLines` reads them: "browser, git". */
function topicSources(facts: Record<string, unknown>): string[] {
  return String(facts.sources ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Clears where the writing refresh got to (commit date, file fingerprints), or forgotten writing
 * would never be read again. Sent messages and prompts need nothing here.
 */
async function forgetWritingPlace(writing: OwnSource[]): Promise<void> {
  const commits = writing.includes('commits');
  const files = writing.includes('documents') || writing.includes('videos');
  if (!commits && !files) return;
  const state = await writingState();
  if (commits) delete state.commitsSince;
  if (files) state.files = {};
  await saveState(state);
}

/**
 * Forgets one source, holding the run's turn throughout (`run-turn.ts`) so no run writes from it
 * meanwhile. Its events, moments and writing go, and topic nodes resting on it alone. The summary
 * goes and `forgotten-at` is set, so recall drops an older reveal. Read cursors, first read and
 * gaps reset; items, things and people are rebuilt from the log. Uuli's claims that rest on it
 * alone go too (never one the user said), and for the calendar every occurrence ahead. Returns
 * what each place lost.
 */
export function forget(kind: SourceKind): Promise<ForgotFromSource> {
  // A run under way ends first, so nothing it built from the source is written after the delete.
  return inRunTurn(async () => {
    const mem = await memory();
    const now = new Date();
    const writing = (Object.keys(WRITING_KIND) as OwnSource[]).filter(
      (own) => WRITING_KIND[own] === kind
    );
    // Before anything goes, so a question asked while this works never gets the old headline.
    await mem.setSetting('forgotten-at', now.toISOString());
    // A chat's debug trace holds the prompt as sent, with lines from every source, so all go.
    await clearTraces();
    // In the Mirror's turn, so a look that read before writes nothing back and one after finds no
    // summary. The writing and log turns come after, outside it.
    await inMirrorTurn(async () => {
      // The summary must be gone, not empty, and memory has no delete for one setting. Uuli's
      // ideas were written from it, so they go too; the ideas set aside stay set aside.
      await mem.db.query(`delete from settings where key in ('summary', 'ideas')`);
      countForget();
    });
    // In the writing and log turns, so no refresh or processor writes back what this takes.
    const counts = await inWritingTurn(async () => {
      const taken = await inLogTurn(() => mem.forgetSource(kind, writing));
      await forgetWritingPlace(writing);
      return taken;
    });
    const window = WINDOW_SOURCE[kind];
    if (window) await forgetWindowRead(window);
    await forgetLastRead(kind);
    await forgetFirstRead(kind);
    // An empty list clears the kind's gaps; the time is not kept for a whole read.
    await noteGaps(kind, now.toISOString(), []);
    // How each chat app was read is said again after the next read.
    if (kind === 'messages') await forgetChatReads();

    const { visible } = await projectItems({ now });
    await projectThings(
      visible.map((item) => ({ id: itemId(item), item })),
      readHome() ?? NO_HOME
    );
    // With its cursor gone, the replay deletes the processor's things itself.
    await resetProcessor(people.id);
    await runProcessors(PROCESSORS, { now });

    const topics = await mem.nodes({ type: 'topic', includeHidden: true });
    await mem.deleteNodes(
      topics
        .filter((t) => {
          const sources = topicSources(t.facts);
          return sources.length > 0 && sources.every((s) => s === kind);
        })
        .map((t) => t.id)
    );
    return counts;
  });
}
