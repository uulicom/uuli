import { json } from '@sveltejs/kit';
import { ROASTS, roastPost, type RoastId } from '#lib/reveal/roast.ts';
import { recorded } from '#lib/server/ai/ledger.ts';
import { openGate, own } from '#lib/server/gate/index.ts';

/** On Share, hand the browser the fixed joke the person saw, after recording the handoff. */
export async function POST({ request }) {
  const id: unknown = (await request.json().catch(() => null))?.id;
  if (typeof id !== 'string' || !Object.hasOwn(ROASTS, id))
    return json({ error: 'Choose a roast.' }, { status: 400 });

  const gate = await openGate('roast');
  const post = await gate.sealValue(own(roastPost(id as RoastId)));
  const result = await recorded(
    {
      gate,
      to: 'web:x.com',
      bytes: Buffer.byteLength(post.text),
      pieces: null,
      tools: false,
      model: null,
      profile: null
    },
    async () => {
      const url = new URL('https://x.com/intent/tweet');
      url.searchParams.set('text', post.text);
      return { ok: true, tokens: null, url: url.href };
    }
  );
  return result.ledgerId
    ? json({ url: result.out.url })
    : json({ error: 'Try sharing again.' }, { status: 503 });
}
