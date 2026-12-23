import { json } from '@sveltejs/kit';
import { z } from 'zod';
import { PEOPLE_BEAT } from '#lib/reveal/chapters.ts';
import { continueAtHome, currentRunId, getRun } from '#lib/server/pipeline.ts';
import { memory } from '@uuli/memory';
import { revealNow } from '#lib/server/reveal/now.ts';
import { ownName } from '#lib/server/writing/name.ts';

// A reserved playback position survives payload updates, including a late AI answer.
const HOME = '@home';

/**
 * The latest reveal as it stands now, read through the truth layer (`revealNow`): its headline and
 * chapter subtitles from their renderings, so a part whose claims no longer stand is gone and what
 * the user told Uuli shows in its place (`headline`, each part marked `told`), and `lines`, each
 * reveal line the user replaced, by observation id. Its name is `ownName`'s, so a name the user
 * told Uuli greets them everywhere. With none, `rebuilt` is when the core swap cleared an older
 * memory (the `core-swap` setting), so the landing can tell a returning user why; a new user gets
 * null.
 */
export async function GET({ url }: { url?: URL } = {}) {
  const mem = await memory();
  // Capture a live run before reading the row so a concurrent save cannot fall between checks.
  const run = getRun(currentRunId() ?? '');
  const running = run && !run.done ? run.id : null;
  const row = await mem.latestRevealRow();
  const home = row?.onboarding_beat === HOME;
  const preparing =
    !!running &&
    row?.run_id === running &&
    row.onboarding_beat !== null &&
    !run?.events.some((event) => event.type === 'reveal');
  // Only Home's first read needs the local findings. Never expose partial provider text.
  const findings =
    home && preparing && url?.searchParams.has('findings') && row?.payload.generatedBy === 'local'
      ? (await revealNow(row.payload)).reveal.observations.slice(0, 3).map((o) => o.claim)
      : undefined;
  const reveal = preparing ? null : row?.payload;
  const swap = reveal ? null : await mem.getSetting<{ at: string }>('core-swap');
  const now = reveal ? await revealNow(reveal) : null;
  return json(
    {
      reveal: now && {
        ...now.reveal,
        name: (await ownName().catch(() => null))?.split(/\s+/)[0] || undefined
      },
      ...(now ? { lines: now.lines, headline: now.headline } : {}),
      ...(!reveal && running ? { running } : {}),
      ...(home && row.run_id ? { home: { run: row.run_id, ready: !preparing, findings } } : {}),
      ...(!home && !preparing && row?.run_id && row.onboarding_beat !== null
        ? { resume: { run: row.run_id, beat: row.onboarding_beat } }
        : {}),
      rebuilt: swap?.at ?? null
    },
    { headers: { 'cache-control': 'no-store' } }
  );
}

const homeChoice = z.object({
  run: z.string().min(1).max(128),
  action: z.enum(['home', 'dismiss'])
});

export async function POST({ request }: { request: Request }) {
  const choice = homeChoice.safeParse(await request.json().catch(() => undefined));
  if (!choice.success) return json({ ok: false }, { status: 400 });
  const { run, action } = choice.data;
  const mem = await memory();
  const row = await mem.latestRevealRow();
  if (
    row?.run_id !== run ||
    row.onboarding_beat === null ||
    (action === 'dismiss' && row.onboarding_beat !== HOME)
  )
    return json({ ok: false }, { status: 409 });
  await mem.setRevealBeat(run, action === 'home' ? HOME : null);
  if (action === 'home') continueAtHome(run);
  return json({ ok: true });
}

const position = z.object({
  run: z.string().min(1).max(128),
  beat: z.string().min(1).max(256).nullable()
});

export async function PUT({ request }: { request: Request }) {
  const input = position.safeParse(await request.json().catch(() => undefined));
  if (!input.success) return json({ ok: false }, { status: 400 });
  const { run, beat } = input.data;
  const mem = await memory();
  if (beat === HOME) return json({ ok: false }, { status: 400 });
  if (beat && beat !== PEOPLE_BEAT) {
    const row = await mem.latestRevealRow();
    if (row?.run_id !== run || !row.payload.script?.some((b) => b.id === beat))
      return json({ ok: false }, { status: 400 });
  }
  await mem.setRevealBeat(run, beat);
  return json({ ok: true });
}
