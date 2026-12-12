import { json } from '@sveltejs/kit';
import {
  keepListing,
  mutedPlaces,
  muteOffers,
  placeKey,
  setMuted,
  type MutedPlace
} from '#lib/server/watch/muted.ts';

/** The places Uuli no longer lists from, and the ones it offers to stop listing from. */
export async function GET() {
  return json({ muted: await mutedPlaces(), offers: await muteOffers() });
}

/**
 * { app, conversation, action }: `mute` stops listing from a place Uuli offers now, `keep` turns
 * that offer down for good, `unmute` lists again from a place muted now. The place is read again
 * here, never one the page made up, and each action takes only a place in its own state.
 */
export async function POST({ request }) {
  const body = (await request.json()) as {
    app?: unknown;
    conversation?: unknown;
    action?: unknown;
  };
  if (typeof body.conversation !== 'string') return json({ ok: false }, { status: 400 });
  const key = placeKey(typeof body.app === 'string' ? body.app : null, body.conversation);
  const among = (places: MutedPlace[]) =>
    places.find((p) => placeKey(p.app, p.conversation) === key);
  if (body.action === 'unmute') {
    const place = among(await mutedPlaces());
    if (!place) return json({ ok: false }, { status: 400 });
    await setMuted(place, false);
  } else if (body.action === 'mute' || body.action === 'keep') {
    const place = among(await muteOffers());
    if (!place) return json({ ok: false }, { status: 400 });
    if (body.action === 'mute') await setMuted(place, true);
    else await keepListing(place);
  } else return json({ ok: false }, { status: 400 });
  return json({ ok: true });
}
