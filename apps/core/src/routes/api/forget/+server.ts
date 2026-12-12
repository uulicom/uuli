import { json } from '@sveltejs/kit';
import { SOURCE_KINDS, type AccessChoice } from '@uuli/contract';
import { memory } from '@uuli/memory';
import { forget, WINDOW_SOURCE, WRITING_KIND } from '#lib/server/forget.ts';
import { currentRunId, getRun } from '#lib/server/pipeline.ts';
import { CARD } from '#lib/server/processors/people.ts';
import { SOURCES } from '#lib/server/sources/index.ts';
import { chatReadNotes, chatReads } from '#lib/server/sources/chat-reads.ts';
import { lastReads, lastWindowRead } from '#lib/server/sources/read.ts';
import { available } from '@uuli/platform';

/**
 * "What Uuli has read": one row per source, with what the log, the day and writing hold from it,
 * the number the row shows and when it was last read. The number is everything held (writing
 * alone counts, as the writing refresh keeps it with no scan) and the time is when the source last
 * finished a read, except for a window source: the events of its last read, and that read's time,
 * so the row's number and time are of one read. `running` says whether a run is under way, as a
 * Forget clicked now waits for it to end. `mail` is the Mail switch and whether mail is kept, for
 * the one line under the rows that says what Uuli does not read. The Messages row also says a chat
 * app or Contacts that was refused, failed or gave nothing while another read (`chat-reads.ts`).
 */
export async function GET() {
  const mem = await memory();
  const held = new Map((await mem.sourceSummary(WRITING_KIND)).map((s) => [s.source, s]));
  // A Contacts card's event only says two handles are one person: no row counts it as read.
  const cards = new Map<string, number>();
  for (const { source } of await mem.events({ kinds: [CARD] })) {
    const kind = source.split('.')[0];
    cards.set(kind, (cards.get(kind) ?? 0) + 1);
  }
  const reads = await lastReads();
  // A row's id is typed as a plain string, so the window sources are looked up by it here.
  const windows = new Map(Object.entries(WINDOW_SOURCE));
  const run = getRun(currentRunId() ?? '');
  const access = await mem.getSetting<AccessChoice>('access');
  const chatNotes =
    access?.deep?.messages === true
      ? chatReadNotes(await chatReads(), new Date(), available('full-disk-access'))
      : [];
  const sources = await Promise.all(
    SOURCES.map(async (s) => {
      const h = held.get(s.id);
      const events = (h?.events ?? 0) - (cards.get(s.id) ?? 0);
      const moments = h?.moments ?? 0;
      const writing = h?.writing ?? 0;
      const window = windows.get(s.id);
      const read = window ? await lastWindowRead(window) : null;
      return {
        id: s.id,
        label: s.label,
        reads: s.reads,
        events,
        moments,
        writing,
        count: window ? (read?.events ?? 0) : events + moments + writing,
        last: window ? (read?.at ?? null) : (reads[s.id] ?? null),
        ...(s.id === 'messages' && chatNotes.length ? { notes: chatNotes } : {})
      };
    })
  );
  // The line under the rows follows the Mail switch and what is kept from Mail (`cannotSee`).
  const mail = {
    on: access?.deep?.mail === true,
    kept: (sources.find((r) => r.id === 'mail')?.count ?? 0) > 0
  };
  return json({ running: !!run && !run.done, sources, mail });
}

/** Forgets one source, `{ source }`: a row's id, which is a scan kind. */
export async function POST({ request }) {
  const body = (await request.json().catch(() => null)) as { source?: unknown } | null;
  const kind = SOURCE_KINDS.find((k) => k === body?.source);
  if (!kind) return json({ ok: false, error: 'No source has that id.' }, { status: 400 });
  return json({ ok: true, ...(await forget(kind)) });
}
