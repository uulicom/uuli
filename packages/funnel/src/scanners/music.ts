// Music: every listening source this Mac can show without a prompt or the
// network. The Apple Music library (every artist, album and genre by plays);
// Spotify's cache (its last 200 plays and saved tracks, resolved to artists
// from its own metadata); a Spotify data export in a picked folder (plays and
// minutes per artist, track and month); which music apps are installed and how
// often they open; the Podcasts shows; what is playing now if Spotify or Music
// already runs; and (with Full Disk Access) the system's now-playing history.
// The browser scanner already counts Spotify and YouTube in the browser.
// Never launches an app, never plays.
import { join } from 'node:path';
import { dayOf, monthOf, type RawItem } from '@uuli/contract';
import { run } from '../util/exec.ts';
import { DAY_MS, fmt, list } from '../util/fs.ts';
import type { Row } from '../util/sqlite.ts';
import { tokensFromName } from '../tokens.ts';
import type { ScanContext, Scanner } from '../types.ts';
import { mdlsMulti, parseMdlsDate } from './apps.ts';
import { readNowPlaying } from './knowledge.ts';
import {
  appleDate,
  findSpotifyExports,
  readMusicLibrary,
  readPodcasts,
  readSpotifyExport,
  readSpotifyLocal,
  type ExportKind,
  type SpotifyLocal,
  type Stream,
  type Track
} from './music-library.ts';

/** Albums with plays, most played first; the long tail adds little. */
const TOP_ALBUMS = 300;
/** Spotify export artists and tracks: enough for any question about taste, not every one-off. */
const EXPORT_ARTISTS = 2_000;
const EXPORT_TRACKS = 300;
const EXPORT_SHOWS = 100;
/** Spotify counts a stream as a play from 30 seconds; shorter ones were skipped. */
const PLAY_MS = 30_000;

interface Player {
  id: string;
  label: string;
  /** Exact process name for `pgrep -x`. */
  process: string;
  /** The AppleScript application name. */
  app: string;
}

export const PLAYERS: Player[] = [
  { id: 'spotify', label: 'Spotify', process: 'Spotify', app: 'Spotify' },
  { id: 'apple-music', label: 'Apple Music', process: 'Music', app: 'Music' }
];

async function isRunning(processName: string): Promise<boolean> {
  const r = await run('/usr/bin/pgrep', ['-x', processName], { timeoutMs: 5_000 });
  return r.ok && r.stdout.trim().length > 0;
}

/**
 * Asks a running player for its state, artist and track. The "is running"
 * guard stops AppleScript from launching the app if it quit in between.
 */
function script(app: string): string {
  return [
    `if application "${app}" is running then`,
    `  tell application "${app}"`,
    '    set s to (player state as text)',
    '    try',
    '      return s & tab & (artist of current track) & tab & (name of current track)',
    '    on error',
    '      return s & tab & "" & tab & ""',
    '    end try',
    '  end tell',
    'end if',
    'return ""'
  ].join('\n');
}

export function parseNowPlaying(
  text: string
): { state: string; artist: string; track: string } | null {
  const [state, artist = '', track = ''] = text.trim().split('\t');
  if (!state) return null;
  return { state: state.trim(), artist: artist.trim(), track: track.trim() };
}

/** A music app worth naming when installed: its bundle name, and the provider it stands for. */
export const MUSIC_APPS: { name: RegExp; id: string; label: string }[] = [
  { name: /^Spotify$/i, id: 'spotify', label: 'Spotify' },
  { name: /^Music$/i, id: 'apple-music', label: 'Apple Music' },
  { name: /^YouTube Music$/i, id: 'youtube-music', label: 'YouTube Music' },
  { name: /^SoundCloud$/i, id: 'soundcloud', label: 'SoundCloud' },
  { name: /^TIDAL$/i, id: 'tidal', label: 'Tidal' },
  { name: /^Amazon Music$/i, id: 'amazon-music', label: 'Amazon Music' },
  { name: /^Pandora$/i, id: 'pandora', label: 'Pandora' },
  { name: /^Deezer$/i, id: 'deezer', label: 'Deezer' },
  { name: /^Bandcamp$/i, id: 'bandcamp', label: 'Bandcamp' }
];

/** Where apps are looked for besides ~/Applications. Tests empty it so no real app is read. */
export const APP_ROOTS: string[] = ['/Applications', '/System/Applications'];

/** Installed music apps: their paths, from the app folders and the browsers' installed web apps. */
export async function findMusicApps(
  home: string
): Promise<{ path: string; id: string; label: string }[]> {
  const roots = [
    ...APP_ROOTS,
    join(home, 'Applications'),
    // YouTube Music and others are often installed as browser web apps.
    join(home, 'Applications', 'Chrome Apps.localized'),
    join(home, 'Applications', 'Edge Apps.localized'),
    join(home, 'Applications', 'Brave Browser Apps.localized')
  ];
  const found = new Map<string, { path: string; id: string; label: string }>();
  const consider = (path: string, name: string) => {
    const app = MUSIC_APPS.find((a) => a.name.test(name.replace(/\.app$/, '')));
    if (app && !found.has(app.id)) found.set(app.id, { path, id: app.id, label: app.label });
  };
  for (const root of roots) {
    const r = await list(root);
    if (!r.ok) continue;
    for (const e of r.entries) {
      const path = join(root, e.name);
      if (e.name.endsWith('.app')) consider(path, e.name);
      else if (root === '/Applications' && e.isDirectory() && !e.name.startsWith('.')) {
        const sub = await list(path);
        if (sub.ok)
          for (const x of sub.entries)
            if (x.name.endsWith('.app')) consider(join(path, x.name), x.name);
      }
    }
  }
  return [...found.values()];
}

/** Whether a Spotify data export sits in the picked folders, so the app can suggest downloading one. */
export async function spotifyExportStatus(
  folders: string[]
): Promise<{ found: boolean; files: number; kinds: ExportKind[] }> {
  const files = await findSpotifyExports(folders);
  return {
    found: files.length > 0,
    files: files.length,
    kinds: [...new Set(files.map((f) => f.kind))]
  };
}

export const musicScanner: Scanner = {
  kind: 'music',
  label: 'Music and podcasts',
  reads:
    'Your Apple Music artists, albums and play counts, what Spotify on this Mac has played and saved, a Spotify data export if you downloaded one, which music apps you use, the podcasts you follow, and what is playing if Spotify or Music is already open. Never plays anything.',
  async run(ctx: ScanContext): Promise<RawItem[]> {
    const items: RawItem[] = [];
    const [library, podcasts, spotify, exportFiles, apps] = await Promise.all([
      readMusicLibrary(ctx.home),
      readPodcasts(ctx.home),
      readSpotifyLocal(ctx.home),
      findSpotifyExports(ctx.folders),
      findMusicApps(ctx.home)
    ]);
    if (library.ok) items.push(...libraryItems(library.tracks));
    else if (library.why !== 'missing') ctx.log(`Apple Music library skipped (${library.why})`);
    if (podcasts.ok) {
      if (podcasts.value === null) ctx.log('Podcasts skipped (unexpected database layout)');
      else items.push(...podcastItems(podcasts.value));
    } else if (podcasts.reason !== 'missing') ctx.log(`Podcasts skipped (${podcasts.reason})`);

    const appItems = await musicAppItems(apps);
    items.push(...appItems);
    if (!spotify.ok && spotify.why === 'denied') ctx.log('Spotify cache skipped (denied)');
    const local = spotify.ok ? spotify.value : null;
    const streams = exportFiles.length ? await readSpotifyExport(exportFiles) : [];
    if (exportFiles.length)
      ctx.log(`Spotify export: ${fmt(exportFiles.length)} files, ${fmt(streams.length)} streams`);
    const spotifyInstalled = apps.some((a) => a.id === 'spotify');
    if (local || streams.length || spotifyInstalled)
      items.push(...spotifyItems(local, streams, exportFiles.length > 0, ctx.now, ctx.log));

    if (ctx.deep.fullDisk) {
      const np = await readNowPlaying(ctx.home, ctx.now);
      if (np.ok && np.value) items.push(...nowPlayingItems(np.value));
      else ctx.log('Listening history skipped (not readable)');
    }

    for (const p of PLAYERS) {
      if (!(await isRunning(p.process))) continue;
      const r = await run('/usr/bin/osascript', ['-e', script(p.app)], { timeoutMs: 10_000 });
      const now = r.ok ? parseNowPlaying(r.stdout) : null;
      if (!now) {
        ctx.log(`${p.label} did not answer`);
        continue;
      }
      const playing = now.state === 'playing';
      const what = now.track ? `${now.track} by ${now.artist}` : 'nothing';
      items.push({
        source: 'music',
        kind: 'now-playing',
        key: p.id,
        label: p.label,
        text: playing
          ? `${p.label} is playing ${what}.`
          : `${p.label} is open and ${now.state}${now.track ? `, last on ${what}` : ''}.`,
        weight: playing ? 1 : 0,
        facts: { state: now.state, artist: now.artist || null, track: now.track || null },
        tokens: tokensFromName(now.artist, 3)
      });
    }
    return items;
  },
  summarize(items) {
    const artists = items.filter((i) => i.kind === 'artist');
    const by = (p: string) => artists.filter((i) => i.facts?.provider === p).length;
    const shows = items.filter((i) => i.kind === 'podcast').length;
    const playing = items.some((i) => i.kind === 'now-playing');
    if (artists.length + shows === 0)
      return playing ? 'Saw what is playing' : 'Nothing was playing';
    return `Read ${fmt(by('apple-music'))} Apple Music and ${fmt(by('spotify'))} Spotify artists, and ${fmt(shows)} podcasts`;
  }
};

/** "Artist feat. Guest" counts toward Artist, so a collaboration does not split their plays. */
export function mainArtist(name: string): string {
  return name.replace(/\s+[([]?(feat\.?|ft\.?|featuring)\s.*$/i, '').trim() || name.trim();
}

const byPlays = (a: { plays: number; tracks: number }, b: { plays: number; tracks: number }) =>
  b.plays - a.plays || b.tracks - a.tracks;

/**
 * Every artist in the Apple Music library, weighted by plays so "my top 10
 * artists" is a sort, with the most played albums and every genre.
 */
export function libraryItems(tracks: Track[]): RawItem[] {
  if (tracks.length === 0) return [];
  type Tally = { plays: number; tracks: number; last: string | null };
  const tally = () => ({ plays: 0, tracks: 0, last: null }) as Tally;
  const add = (t: Tally, track: Track) => {
    t.plays += track.plays;
    t.tracks++;
    if (track.lastPlayed && (!t.last || track.lastPlayed > t.last)) t.last = track.lastPlayed;
  };
  const artists = new Map<string, Tally>();
  const albums = new Map<string, Tally & { album: string; artist: string }>();
  const genres = new Map<string, Tally>();
  let plays = 0;
  for (const t of tracks) {
    plays += t.plays;
    const artist = t.artist ? mainArtist(t.artist) : '';
    if (artist) {
      const a = artists.get(artist) ?? tally();
      add(a, t);
      artists.set(artist, a);
    }
    if (t.album) {
      const who = t.albumArtist || artist;
      const key = `${who}\u0000${t.album}`;
      const a = albums.get(key) ?? { ...tally(), album: t.album, artist: who };
      add(a, t);
      albums.set(key, a);
    }
    if (t.genre) {
      const g = genres.get(t.genre) ?? tally();
      add(g, t);
      genres.set(t.genre, g);
    }
  }
  const items: RawItem[] = [
    {
      source: 'music',
      kind: 'music-library',
      key: 'apple-music',
      label: 'Apple Music library',
      text: `An Apple Music library of ${fmt(tracks.length)} tracks by ${fmt(artists.size)} artists, played ${fmt(plays)} times.`,
      weight: plays,
      facts: { tracks: tracks.length, artists: artists.size, plays },
      tokens: ['music']
    }
  ];
  let rank = 0;
  for (const [artist, a] of [...artists].sort((x, y) => byPlays(x[1], y[1]))) {
    const last = a.last ? dayOf(new Date(a.last)) : null;
    items.push({
      source: 'music',
      kind: 'artist',
      key: `apple-music:${artist}`,
      label: artist,
      text: a.plays
        ? `${artist}: played ${fmt(a.plays)} times across ${fmt(a.tracks)} tracks in Apple Music${last ? `, last on ${last}` : ''}.`
        : `${fmt(a.tracks)} tracks by ${artist} in Apple Music, not played on this Mac.`,
      weight: a.plays,
      at: a.last ?? undefined,
      facts: {
        plays: a.plays,
        tracks: a.tracks,
        lastPlayed: last,
        provider: 'apple-music',
        rank: a.plays ? ++rank : null
      },
      tokens: tokensFromName(artist, 3)
    });
  }
  const played = [...albums.values()].filter((a) => a.plays > 0).sort(byPlays);
  for (const a of played.slice(0, TOP_ALBUMS)) {
    const last = a.last ? dayOf(new Date(a.last)) : null;
    items.push({
      source: 'music',
      kind: 'album',
      key: `apple-music:${a.artist}:${a.album}`,
      label: a.album,
      text: `${a.album}${a.artist ? ` by ${a.artist}` : ''}: played ${fmt(a.plays)} times in Apple Music.`,
      weight: a.plays,
      at: a.last ?? undefined,
      facts: {
        plays: a.plays,
        tracks: a.tracks,
        artist: a.artist || null,
        lastPlayed: last,
        provider: 'apple-music'
      },
      tokens: [...new Set([...tokensFromName(a.album, 3), ...tokensFromName(a.artist, 3)])]
    });
  }
  for (const [genre, g] of [...genres].sort((x, y) => byPlays(x[1], y[1]))) {
    items.push({
      source: 'music',
      kind: 'genre',
      key: genre,
      label: genre,
      text: `${fmt(g.tracks)} ${genre} tracks in the library, played ${fmt(g.plays)} times.`,
      weight: g.plays,
      facts: { plays: g.plays, tracks: g.tracks, provider: 'apple-music' },
      tokens: tokensFromName(genre, 3)
    });
  }
  return items;
}

/** Installed music apps with Spotlight's open count and last use. */
export async function musicAppItems(
  apps: { path: string; id: string; label: string }[]
): Promise<RawItem[]> {
  if (apps.length === 0) return [];
  const rows = await mdlsMulti(
    ['kMDItemUseCount', 'kMDItemLastUsedDate'],
    apps.map((a) => a.path)
  );
  return apps.map((a, i) => {
    const uses = Number.parseInt(rows[i]?.[0] ?? '', 10) || 0;
    const last = parseMdlsDate(rows[i]?.[1] ?? '');
    return {
      source: 'music',
      kind: 'music-app',
      key: a.id,
      label: a.label,
      text: uses
        ? `The ${a.label} app is installed and has been opened ${fmt(uses)} times${last ? `, last on ${dayOf(last)}` : ''}.`
        : `The ${a.label} app is installed but Spotlight has not seen it opened.`,
      weight: uses,
      at: last?.toISOString(),
      facts: { provider: a.id, uses, lastUsed: last ? dayOf(last) : null },
      tokens: tokensFromName(a.label, 3)
    } satisfies RawItem;
  });
}

/** The user's own month of a time, as YYYY-MM. */
const yearMonth = (iso: string) => monthOf(new Date(iso));
const month = (iso: string) => `m${yearMonth(iso)}`;

/**
 * Spotify artists from both sources, one item per artist: the export's plays,
 * minutes and months, and the cache's recent plays and saved tracks. Weight is
 * plays plus saved tracks, so a long export history leads and a fresh install
 * still ranks by what it has.
 */
export function spotifyItems(
  local: SpotifyLocal | null,
  streams: Stream[],
  exportFound: boolean,
  now: Date,
  log: (m: string) => void = () => {}
): RawItem[] {
  type A = {
    plays: number;
    ms: number;
    tracks: Set<string>;
    first: string;
    last: string;
    months: Record<string, number>;
    recent: number;
    recentLast: string;
    saved: number;
  };
  const artists = new Map<string, A>();
  const get = (name: string) => {
    let a = artists.get(name);
    if (!a) {
      a = {
        plays: 0,
        ms: 0,
        tracks: new Set(),
        first: '',
        last: '',
        months: {},
        recent: 0,
        recentLast: '',
        saved: 0
      };
      artists.set(name, a);
    }
    return a;
  };

  // The export: music streams by artist and track, podcasts by show, all by month.
  const tracks = new Map<
    string,
    { artist: string; track: string; plays: number; ms: number; last: string }
  >();
  const shows = new Map<string, { plays: number; ms: number; last: string }>();
  const totals: Record<string, number> = {};
  let exportPlays = 0;
  let exportMs = 0;
  let first = '';
  let last = '';
  for (const s of streams) {
    const counted = s.ms >= PLAY_MS;
    exportMs += s.ms;
    if (!first || s.at < first) first = s.at;
    if (s.at > last) last = s.at;
    if (counted) {
      exportPlays++;
      totals[month(s.at)] = (totals[month(s.at)] ?? 0) + 1;
    }
    if (s.artist && s.track) {
      const a = get(mainArtist(s.artist));
      a.ms += s.ms;
      if (!a.first || s.at < a.first) a.first = s.at;
      if (s.at > a.last) a.last = s.at;
      if (counted) {
        a.plays++;
        a.tracks.add(s.track);
        a.months[month(s.at)] = (a.months[month(s.at)] ?? 0) + 1;
      }
      const tk = `${s.artist}\u0000${s.track}`;
      const t = tracks.get(tk) ?? { artist: s.artist, track: s.track, plays: 0, ms: 0, last: '' };
      t.ms += s.ms;
      if (counted) t.plays++;
      if (s.at > t.last) t.last = s.at;
      tracks.set(tk, t);
    } else if (s.show) {
      const sh = shows.get(s.show) ?? { plays: 0, ms: 0, last: '' };
      sh.ms += s.ms;
      if (counted) sh.plays++;
      if (s.at > sh.last) sh.last = s.at;
      shows.set(s.show, sh);
    }
  }

  // The cache: each recent play and saved track counts once for each of its artists.
  let resolved = 0;
  let oldest = '';
  if (local) {
    for (const p of local.plays) {
      const names = local.artists.get(p.track);
      if (!oldest || p.at < oldest) oldest = p.at;
      if (!names) continue;
      resolved++;
      for (const n of names) {
        const a = get(n);
        a.recent++;
        if (p.at > a.recentLast) a.recentLast = p.at;
      }
    }
    // The recently played index has no times; it adds artists the history has already dropped.
    const inHistory = new Set(local.plays.map((p) => p.track));
    for (const id of local.recent) {
      if (inHistory.has(id)) continue;
      for (const n of local.artists.get(id) ?? []) get(n).recent++;
    }
    for (const id of new Set(local.saved))
      for (const n of local.artists.get(id) ?? []) get(n).saved++;
  }
  const days = oldest ? Math.max(1, Math.round((now.getTime() - Date.parse(oldest)) / DAY_MS)) : 0;

  const weight = (a: A) => a.plays + a.recent + a.saved;
  const ranked = [...artists]
    .filter(([, a]) => weight(a) > 0)
    .sort((x, y) => weight(y[1]) - weight(x[1]));
  if (ranked.length > EXPORT_ARTISTS)
    log(`Spotify: ${fmt(ranked.length - EXPORT_ARTISTS)} artists with fewest plays left out`);
  const items: RawItem[] = [];
  const minutes = (ms: number) => Math.round(ms / 60_000);
  ranked.slice(0, EXPORT_ARTISTS).forEach(([name, a], i) => {
    const parts: string[] = [];
    if (a.plays)
      parts.push(
        `played ${fmt(a.plays)} times (${fmt(minutes(a.ms))} minutes) on Spotify between ${yearMonth(a.first)} and ${yearMonth(a.last)}`
      );
    if (a.recent) parts.push(`${fmt(a.recent)} plays in Spotify's recent history on this Mac`);
    if (a.saved) parts.push(`${fmt(a.saved)} saved tracks`);
    const lastPlayed = [a.last, a.recentLast].sort().pop() || '';
    items.push({
      source: 'music',
      kind: 'artist',
      key: `spotify:${name}`,
      label: name,
      text: `${name}: ${parts.join(', ')}.`,
      weight: weight(a),
      at: lastPlayed || undefined,
      facts: {
        provider: 'spotify',
        plays: a.plays,
        minutes: minutes(a.ms),
        tracks: a.tracks.size,
        firstPlayed: a.first ? dayOf(new Date(a.first)) : null,
        lastPlayed: lastPlayed ? dayOf(new Date(lastPlayed)) : null,
        recentPlays: a.recent,
        saved: a.saved,
        rank: i + 1,
        ...a.months
      },
      tokens: tokensFromName(name, 3)
    });
  });

  const topTracks = [...tracks.values()]
    .filter((t) => t.plays > 0)
    .sort((x, y) => y.plays - x.plays || y.ms - x.ms);
  for (const t of topTracks.slice(0, EXPORT_TRACKS)) {
    items.push({
      source: 'music',
      kind: 'track',
      key: `spotify:${t.artist}:${t.track}`,
      label: t.track,
      text: `${t.track} by ${t.artist}: played ${fmt(t.plays)} times on Spotify, ${fmt(minutes(t.ms))} minutes.`,
      weight: t.plays,
      at: t.last,
      facts: {
        provider: 'spotify',
        artist: t.artist,
        plays: t.plays,
        minutes: minutes(t.ms),
        lastPlayed: dayOf(new Date(t.last))
      },
      tokens: [...new Set([...tokensFromName(t.track, 3), ...tokensFromName(t.artist, 3)])]
    });
  }
  const topShows = [...shows].filter(([, v]) => v.ms > 0).sort((x, y) => y[1].ms - x[1].ms);
  for (const [show, v] of topShows.slice(0, EXPORT_SHOWS)) {
    items.push({
      source: 'music',
      kind: 'podcast',
      key: `spotify:${show}`,
      label: show,
      text: `Listened to the podcast ${show} on Spotify: ${fmt(v.plays)} episodes, ${fmt(minutes(v.ms))} minutes.`,
      weight: v.plays || 1,
      at: v.last,
      facts: {
        provider: 'spotify',
        plays: v.plays,
        minutes: minutes(v.ms),
        lastPlayed: dayOf(new Date(v.last))
      },
      tokens: tokensFromName(show, 4)
    });
  }

  const facts: Record<string, string | number | boolean | null> = {
    provider: 'spotify',
    artists: Math.min(ranked.length, EXPORT_ARTISTS),
    export: exportFound,
    accounts: local?.accounts ?? 0,
    recentPlays: local?.plays.length ?? 0,
    recentResolved: resolved,
    recentDays: days,
    saved: local ? new Set(local.saved).size : 0,
    playlists: local?.playlists ?? 0,
    exportPlays,
    exportMinutes: minutes(exportMs),
    exportFirst: first ? dayOf(new Date(first)) : null,
    exportLast: last ? dayOf(new Date(last)) : null,
    ...totals
  };
  const sentences = [
    local
      ? `Spotify on this Mac shows ${fmt(local.plays.length)} plays over the last ${fmt(days)} days and ${fmt(facts.saved as number)} saved tracks.`
      : 'Spotify is installed but its cache could not be read.',
    exportFound
      ? `A Spotify data export holds ${fmt(exportPlays)} plays (${fmt(minutes(exportMs))} minutes) from ${String(facts.exportFirst).slice(0, 7)} to ${String(facts.exportLast).slice(0, 7)}.`
      : 'No Spotify data export was found in the picked folders.'
  ];
  items.unshift({
    source: 'music',
    kind: 'music-library',
    key: 'spotify',
    label: 'Spotify',
    text: sentences.join(' '),
    weight: exportPlays + (local?.plays.length ?? 0),
    at: last || undefined,
    facts,
    tokens: ['spotify', 'music']
  });
  return items;
}

export function podcastItems(rows: Row[]): RawItem[] {
  const items: RawItem[] = [];
  for (const r of rows) {
    const title = String(r.title ?? '').trim();
    if (!title) continue;
    const plays = Number(r.plays) || 0;
    const subscribed = Number(r.subscribed) > 0;
    if (!subscribed && plays === 0) continue;
    const last = appleDate(r.last);
    items.push({
      source: 'music',
      kind: 'podcast',
      key: title,
      label: title,
      text: subscribed
        ? `Follows the podcast ${title}, ${fmt(plays)} episode plays.`
        : `Listened to the podcast ${title}, ${fmt(plays)} episode plays.`,
      weight: plays || 1,
      at: last ?? undefined,
      facts: { subscribed, plays, lastPlayed: last ? dayOf(new Date(last)) : null },
      tokens: tokensFromName(title, 4)
    });
  }
  return items;
}

export function nowPlayingItems(rows: Row[]): RawItem[] {
  const items: RawItem[] = [];
  for (const r of rows) {
    const artist = String(r.artist ?? '').trim();
    const plays = Number(r.plays) || 0;
    if (!artist || plays === 0) continue;
    items.push({
      source: 'music',
      kind: 'artist',
      key: `now-playing:${artist}`,
      label: artist,
      text: `Played ${artist} ${fmt(plays)} times in the last 30 days.`,
      weight: plays,
      facts: { plays30d: plays, provider: 'macos-now-playing' },
      tokens: tokensFromName(artist, 3)
    });
  }
  return items;
}
