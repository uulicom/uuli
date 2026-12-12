// Every date the music and creative scanners give an item is the user's own day, not the UTC one.
// Each zone runs in this one process (`inZone`). Kiritimati is 14 hours ahead of UTC and Pago Pago
// 11 behind, so one of 23:30 and 00:30 local is on another UTC day in each. Every artist, show and
// project is made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { RawItem } from '@uuli/contract';
import { creativeItems, type CreativeApp } from '../src/scanners/creative.ts';
import { libraryItems, podcastItems, spotifyItems } from '../src/scanners/music.ts';
import { ctxFor, inZone, tempHome } from './helpers.ts';

const APPLE_EPOCH = 978_307_200;

/** Each scanner's items for one thing at 23:30 on Nov 20 and one at 00:30 on Nov 21, local. */
async function itemsNow(home: string): Promise<RawItem[]> {
  const late = new Date(2026, 10, 20, 23, 30).toISOString();
  const early = new Date(2026, 10, 21, 0, 30).toISOString();
  const track = (artist: string, lastPlayed: string) => ({
    artist,
    album: `${artist} Live`,
    albumArtist: '',
    genre: 'Folk',
    plays: 2,
    lastPlayed
  });
  const stream = (at: string, artist: string, show?: string) => ({
    at,
    ms: 60_000,
    artist: show ? '' : artist,
    track: show ? '' : `${artist} Song`,
    album: '',
    show: show ?? '',
    episode: show ? 'One' : '',
    kind: 'extended' as const
  });
  const appleSecs = (iso: string) => Date.parse(iso) / 1000 - APPLE_EPOCH;
  const kiln: CreativeApp = {
    id: 'kiln',
    label: 'Kiln Studio',
    app: /^Kiln Studio$/,
    formats: [],
    recents: async () => [
      { name: 'Late Glaze', at: late },
      { name: 'Early Glaze', at: early }
    ]
  };
  const now = new Date(2026, 10, 25, 12);
  return [
    ...libraryItems([track('Late Band', late), track('Early Band', early)]),
    ...spotifyItems(
      null,
      [
        stream(late, 'Late Choir'),
        stream(early, 'Early Choir'),
        stream(late, '', 'Late Hour'),
        stream(early, '', 'Early Hour')
      ],
      true,
      now
    ),
    ...podcastItems([
      { title: 'Late Garden', plays: 1, subscribed: 1, last: appleSecs(late) },
      { title: 'Early Garden', plays: 1, subscribed: 1, last: appleSecs(early) }
    ]),
    ...(await creativeItems(
      ctxFor(home, [], now),
      [
        {
          source: 'apps',
          kind: 'app',
          key: 'Kiln Studio',
          label: 'Kiln Studio',
          text: '',
          weight: 1,
          facts: { uses: 1, lastUsed: null }
        }
      ],
      { apps: [kiln], lister: async () => [] }
    ))
  ];
}

for (const zone of ['Pacific/Kiritimati', 'Pacific/Pago_Pago']) {
  test(`music and creative items carry the user's own day, in ${zone}`, () =>
    inZone(zone, async () => {
      const { home, cleanup } = tempHome();
      try {
        const items = await itemsNow(home);
        const item = (kind: string, label: string) => {
          const found = items.find((i) => i.kind === kind && i.label === label);
          assert.ok(found, `no ${kind} ${label} in ${JSON.stringify(items)}`);
          return found;
        };
        for (const [when, day] of [
          ['Late', '2026-11-20'],
          ['Early', '2026-11-21']
        ]) {
          // Apple Music: the artist's line and fact, and the album's fact.
          const artist = item('artist', `${when} Band`);
          assert.equal(artist.facts?.lastPlayed, day);
          assert.match(artist.text, new RegExp(`last on ${day}\\.$`));
          assert.equal(item('album', `${when} Band Live`).facts?.lastPlayed, day);
          // Spotify's export: the artist, its track and a show.
          const choir = item('artist', `${when} Choir`);
          assert.deepEqual([choir.facts?.firstPlayed, choir.facts?.lastPlayed], [day, day]);
          assert.equal(item('track', `${when} Choir Song`).facts?.lastPlayed, day);
          assert.equal(item('podcast', `${when} Hour`).facts?.lastPlayed, day);
          // Apple Podcasts.
          assert.equal(item('podcast', `${when} Garden`).facts?.lastPlayed, day);
          // A creative app's recent project: the fact and the embedded line.
          const glaze = item('creative-recent', `${when} Glaze`);
          assert.equal(glaze.facts?.opened, day);
          assert.equal(glaze.text, `Recently opened ${when} Glaze in Kiln Studio on ${day}.`);
        }
        const spotify = item('music-library', 'Spotify');
        assert.deepEqual(
          [spotify.facts?.exportFirst, spotify.facts?.exportLast],
          ['2026-11-20', '2026-11-21']
        );
        // The app's last use is its newest recent project's day.
        assert.equal(item('creative-app', 'Kiln Studio').facts?.lastUsed, '2026-11-21');
      } finally {
        cleanup();
      }
    }));
}
