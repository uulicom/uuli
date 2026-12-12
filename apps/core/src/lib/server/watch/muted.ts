// Places the user told Uuli to stop listing from: a channel, a group or a sender whose lines kept
// being "Not for me". Kept by the app and the conversation's own key in it, never by its words. A
// muted place's new lines make no list item and are not sent to the sorter; the day and Memory
// still keep them, and the link check still warns of a scam there.
// docs/decisions/2026-12-11_not-for-me-teaches-where-to-stop-listing.md
import { memory } from '@uuli/memory';
import { notMinePlaces } from '../truth/list.ts';

/** The setting that holds the muted places and the offers the user turned down, each by key. */
const SETTING = 'list-muted';

/** How many "Not for me" from one place before Uuli offers to stop listing from it. */
export const OFFER_AT = 3;

/** One place, as the page names it. */
export interface MutedPlace {
  /** The conversation's key in its app (`keepers.conversation`). */
  conversation: string;
  app: string | null;
  /** The channel, group or person, as the app names it. */
  name: string;
}

interface Stored {
  places?: Record<string, MutedPlace>;
  /** Places whose offer the user turned down: never offered again. */
  kept?: Record<string, true>;
}

/**
 * A place's key: its app and its conversation there. One address can be a conversation in Mail
 * and in Messages, and those are two places.
 */
export const placeKey = (app: string | null | undefined, conversation: string): string =>
  JSON.stringify([app ?? '', conversation]);

async function stored(): Promise<Required<Stored>> {
  const s = await (await memory()).getSetting<Stored>(SETTING);
  return { places: s?.places ?? {}, kept: s?.kept ?? {} };
}

/** The places Uuli no longer lists from. */
export const mutedPlaces = async (): Promise<MutedPlace[]> =>
  Object.values((await stored()).places);

/** The muted places' keys (`placeKey`), for the list's reader. */
export async function mutedKeys(): Promise<Set<string>> {
  return new Set(Object.keys((await stored()).places));
}

/**
 * The places to offer: `OFFER_AT` or more items from one place the user called "Not for me", not
 * muted and not turned down before. Counted by the place's key and the stored reason, never by
 * any word.
 */
export async function muteOffers(): Promise<(MutedPlace & { count: number })[]> {
  const { places, kept } = await stored();
  return (await notMinePlaces(OFFER_AT))
    .filter((p) => {
      const key = placeKey(p.app, p.conversation);
      return !(key in places) && !(key in kept);
    })
    .sort((a, b) => b.count - a.count);
}

/**
 * Stops listing from a place, or lists from it again. One statement that changes only this
 * place's key, so two presses at once both stay.
 */
export async function setMuted(place: MutedPlace, on: boolean): Promise<void> {
  const { conversation, app, name } = place;
  await (
    await memory()
  ).mergeSetting(
    SETTING,
    {},
    {
      field: 'places',
      set: { [placeKey(app, conversation)]: on ? { conversation, app, name } : null }
    }
  );
}

/** "Keep listing": the offer for this place is not made again. */
export async function keepListing(place: Pick<MutedPlace, 'app' | 'conversation'>): Promise<void> {
  await (
    await memory()
  ).mergeSetting(
    SETTING,
    {},
    { field: 'kept', set: { [placeKey(place.app, place.conversation)]: true } }
  );
}
