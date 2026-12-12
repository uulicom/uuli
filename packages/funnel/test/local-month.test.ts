// Every month the music, creative and screenshots scanners count by is the user's own month, not
// the UTC one. Each zone runs in this one process (`inZone`). Kiritimati is 14 hours ahead of UTC
// and Pago Pago 11 behind, so one of 23:30 on Oct 31 and 00:30 on Nov 1 local is in another UTC
// month in each. Spotlight is never asked: the Mac reader's months are checked through
// `monthRanges`, the bounds its queries use. Every artist and file is made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RawItem } from '@uuli/contract';
import { monthKeys, workFromTimes } from '../src/scanners/creative.ts';
import { spotifyItems } from '../src/scanners/music.ts';
import { monthRanges } from '../src/scanners/screenshots.ts';
import { windowsScreenshotsScanner } from '../src/scanners/windows/screenshots.ts';
import { ctxFor, inZone, tempHome } from './helpers.ts';

interface Seen {
  late: number;
  early: number;
  music: RawItem[];
  work: Record<string, number>;
  keys: string[];
  ranges: [string, string, string][];
  labels: string[];
  windows: RawItem[];
}

/** Each month reader with one thing late on Oct 31 and one early on Nov 1, local. */
async function seenNow(home: string): Promise<Seen> {
  const late = new Date(2026, 9, 31, 23, 30);
  const early = new Date(2026, 10, 1, 0, 30);
  const now = new Date(2026, 10, 25, 12);
  const stream = (at: Date, artist: string) => ({
    at: at.toISOString(),
    ms: 60_000,
    artist,
    track: `${artist} Song`,
    album: '',
    show: '',
    episode: '',
    kind: 'extended' as const
  });
  const shots = join(home, 'Pictures', 'Screenshots');
  mkdirSync(shots, { recursive: true });
  for (const [name, at] of [
    ['late.png', late],
    ['early.png', early]
  ] as const) {
    writeFileSync(join(shots, name), '');
    utimesSync(join(shots, name), at, at);
  }
  return {
    late: late.getTime(),
    early: early.getTime(),
    music: spotifyItems(
      null,
      [stream(late, 'Late Choir'), stream(early, 'Early Choir')],
      true,
      now
    ),
    work: workFromTimes([late.getTime(), early.getTime()], now).months,
    keys: [monthKeys(late, 1)[0], monthKeys(early, 1)[0]],
    ranges: monthRanges(now, 3),
    labels: [monthRanges(late, 1)[0][0], monthRanges(early, 1)[0][0]],
    windows: await windowsScreenshotsScanner.run(ctxFor(home, [], now))
  };
}

for (const zone of ['Pacific/Kiritimati', 'Pacific/Pago_Pago']) {
  /** What the readers give in `zone`, read once for this zone's rows. */
  let seen: Seen | undefined;
  const inThisZone = (row: (seen: Seen) => void) => () =>
    inZone(zone, async () => {
      if (!seen) {
        const { home, cleanup } = tempHome();
        try {
          seen = await seenNow(home);
        } finally {
          cleanup();
        }
      }
      row(seen);
    });

  test(
    `Spotify counts each play in the user's own month, in ${zone}`,
    inThisZone((seen) => {
      const artist = (label: string) =>
        seen.music.find((i) => i.kind === 'artist' && i.label === label);
      const lateChoir = artist('Late Choir');
      const earlyChoir = artist('Early Choir');
      assert.equal(lateChoir?.facts?.['m2026-10'], 1, JSON.stringify(lateChoir));
      assert.equal(lateChoir?.facts?.['m2026-11'], undefined, JSON.stringify(lateChoir));
      assert.match(lateChoir?.text ?? '', /between 2026-10 and 2026-10\.$/);
      assert.equal(earlyChoir?.facts?.['m2026-11'], 1, JSON.stringify(earlyChoir));
      assert.equal(earlyChoir?.facts?.['m2026-10'], undefined, JSON.stringify(earlyChoir));
      assert.match(earlyChoir?.text ?? '', /between 2026-11 and 2026-11\.$/);
      const library = seen.music.find((i) => i.kind === 'music-library');
      assert.equal(library?.facts?.['m2026-10'], 1, JSON.stringify(library));
      assert.equal(library?.facts?.['m2026-11'], 1, JSON.stringify(library));
    })
  );

  test(
    `a creative format's work is counted in the user's own month, in ${zone}`,
    inThisZone((seen) => {
      assert.equal(seen.work['m2026-10'], 1, JSON.stringify(seen.work));
      assert.equal(seen.work['m2026-11'], 1, JSON.stringify(seen.work));
      assert.deepEqual(seen.keys, ['m2026-10', 'm2026-11']);
    })
  );

  test(
    `the Mac's screenshot months start and end at the user's own midnight, in ${zone}`,
    inThisZone((seen) => {
      assert.deepEqual(seen.labels, ['2026-10', '2026-11']);
      const range = (label: string) => {
        const found = seen.ranges.find(([l]) => l === label);
        assert.ok(found, `no ${label} in ${JSON.stringify(seen.ranges)}`);
        return [Date.parse(found[1]), Date.parse(found[2])];
      };
      const [octStart, octEnd] = range('2026-10');
      const [novStart, novEnd] = range('2026-11');
      assert.ok(octStart <= seen.late && seen.late < octEnd, JSON.stringify(seen.ranges));
      assert.ok(novStart <= seen.early && seen.early < novEnd, JSON.stringify(seen.ranges));
    })
  );

  test(
    `Windows screenshots are counted in the user's own month, in ${zone}`,
    inThisZone((seen) => {
      const months = seen.windows.filter((i) => i.kind === 'screenshot-month');
      assert.deepEqual(
        months.map((i) => [i.key, i.weight]),
        [
          ['2026-11', 1],
          ['2026-10', 1]
        ]
      );
    })
  );
}
