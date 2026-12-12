// Recent listening, from macOS's knowledgeC database. macOS
// guards it, so it is read only when the user granted Full Disk Access; the
// copy itself is the test, and a refused copy is a quiet skip, never an error.
import { join } from 'node:path';
import { DAY_MS } from '../util/fs.ts';
import { APPLE_EPOCH_OFFSET, queryCopy, type CopyResult, type Row } from '../util/sqlite.ts';

export function knowledgePath(home: string): string {
  return join(home, 'Library', 'Application Support', 'Knowledge', 'knowledgeC.db');
}

/** Apple seconds (since 2001) for a Date. */
export function appleSeconds(d: Date): number {
  return Math.floor(d.getTime() / 1000) - APPLE_EPOCH_OFFSET;
}

export function nowPlayingSql(since: Date): string {
  return `select m.Z_DKNOWPLAYINGMETADATAKEY__ARTIST as artist, count(*) as plays from ZOBJECT o join ZSTRUCTUREDMETADATA m on o.ZSTRUCTUREDMETADATA = m.Z_PK where o.ZSTREAMNAME = '/media/nowPlaying' and o.ZSTARTDATE >= ${appleSeconds(since)} and m.Z_DKNOWPLAYINGMETADATAKEY__ARTIST is not null group by artist order by plays desc limit 40;`;
}

/** "com.apple.Safari" reads as "Safari" when no installed app claims the id. */
export function nameFromBundleId(id: string): string {
  const last = id.split('.').filter(Boolean).at(-1) ?? id;
  return last.charAt(0).toUpperCase() + last.slice(1);
}

export type KnowledgeRead = CopyResult<Row[] | null>;

/** Artists played in the last 30 days, from the system's now-playing history. */
export function readNowPlaying(home: string, now: Date): Promise<KnowledgeRead> {
  return queryCopy(knowledgePath(home), nowPlayingSql(new Date(now.getTime() - 30 * DAY_MS)));
}
