// Where a time-cursor source starts after a breather or a turn-on. Its own module so a source need
// not load the reader (memory and the processors).
import type { SourceContext } from '@uuli/contract';

/** Now, or the cursor if it is later: never back, so the gap is never read. */
export async function nowOrLater(ctx: SourceContext, since: string): Promise<string> {
  const now = ctx.now.toISOString();
  return now > since ? now : since;
}
