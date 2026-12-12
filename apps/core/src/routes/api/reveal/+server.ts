import { json } from '@sveltejs/kit';
import { memory } from '@uuli/memory';
import { revealNow } from '#lib/server/reveal/now.ts';
import { ownName } from '#lib/server/writing/name.ts';

/**
 * The latest reveal as it stands now, read through the truth layer (`revealNow`): its headline and
 * chapter subtitles from their renderings, so a part whose claims no longer stand is gone and what
 * the user told Uuli shows in its place (`headline`, each part marked `told`), and `lines`, each
 * reveal line the user replaced, by observation id. Its name is `ownName`'s, so a name the user
 * told Uuli greets them everywhere. With none, `rebuilt` is when the core swap cleared an older
 * memory (the `core-swap` setting), so the landing can tell a returning user why; a new user gets
 * null.
 */
export async function GET() {
  const mem = await memory();
  const reveal = await mem.latestReveal();
  const swap = reveal ? null : await mem.getSetting<{ at: string }>('core-swap');
  const now = reveal ? await revealNow(reveal) : null;
  return json({
    reveal: now && {
      ...now.reveal,
      name: (await ownName().catch(() => null))?.split(/\s+/)[0] || undefined
    },
    ...(now ? { lines: now.lines, headline: now.headline } : {}),
    rebuilt: swap?.at ?? null
  });
}
