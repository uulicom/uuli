// Photo, video and document details on Windows, from the Windows Search index: the
// Mac's Spotlight attributes have their twin in Windows' property system, and the
// index keeps those properties for every file it covers (by default the user's
// folders). Asking the index opens no file, so nothing kept only in the cloud is
// downloaded and no file's bytes are parsed here. One PowerShell run asks about every
// file by its URL, so the cost follows the files asked, not the size of their folders.
import { os as current, type Os } from './os.ts';
import { powershell } from './powershell.ts';

/** What the index knows about one file; a field it does not know is left out. */
export interface MediaDetails {
  /** Length of audio or video (`System.Media.Duration`). */
  durationSec?: number;
  /** Pixel size: `System.Image.*Size` for a picture, `System.Video.Frame*` for a video. */
  width?: number;
  height?: number;
  /** The camera or phone that took it (`System.Photo.CameraModel`). */
  device?: string;
  /** How many authors it names (`System.Author`); never the names. */
  authors?: number;
}

/** How PowerShell reaches the Windows Search index; the tests ask it too, to learn if it is on. */
export const SEARCH_CONNECTION =
  "Provider=Search.CollatorDSO;Extended Properties='Application=Windows';";

/**
 * One row per URL on stdin that the index holds, with at least one detail:
 * `[URL, duration in 100 ns units, image width, image height, frame width, frame height,
 * camera model, author count]`, each null when unknown. A URL outside the index gives no row.
 * URLs go in on stdin in batches, one query each, and a quote in one is doubled, which is how
 * the index's SQL escapes it. The index compares URLs without regard to case.
 */
const SCRIPT = `
$conn = New-Object -ComObject ADODB.Connection
$conn.Open("${SEARCH_CONNECTION}")
$rows = New-Object System.Collections.ArrayList
foreach ($batch in @($in)) {
  $where = (@($batch) | ForEach-Object { "System.ItemUrl='" + ([string]$_).Replace("'", "''") + "'" }) -join ' OR '
  $rs = New-Object -ComObject ADODB.Recordset
  $rs.Open("SELECT System.ItemUrl, System.Media.Duration, System.Image.HorizontalSize, System.Image.VerticalSize, System.Video.FrameWidth, System.Video.FrameHeight, System.Photo.CameraModel, System.Author FROM SystemIndex WHERE " + $where, $conn)
  # Every field of every row in one call: reading them one by one costs about 1.5 ms a row.
  if (-not $rs.EOF) {
    $data = $rs.GetRows()
    for ($r = 0; $r -lt $data.GetLength(1); $r++) {
      $row = New-Object object[] 8
      $known = $false
      for ($c = 0; $c -lt 8; $c++) {
        $v = $data[$c, $r]
        if ($v -isnot [DBNull]) { $row[$c] = $v; if ($c -gt 0) { $known = $true } }
      }
      $row[0] = [string]$row[0]
      if ($row[7] -ne $null) { $row[7] = @($row[7]).Count }
      if ($known) { [void]$rows.Add($row) }
    }
  }
  $rs.Close()
}
$conn.Close()
ConvertTo-Json -Compress -Depth 3 -InputObject @($rows)
`;

/** Files in one query: the index refuses about 100 or more as too complex (HRESULT 0x80041606). */
const PATHS_PER_QUERY = 50;

/** Runs the index query for each batch of URLs; the parsed JSON, or null when it did not answer. */
export type IndexQuery = (batches: string[][]) => Promise<unknown>;

/**
 * The index's URL for a path: `file:` and the path with forward slashes, never percent-encoded.
 * The index's display path cannot be the key: it can name a folder differently from the disk.
 */
function indexUrl(path: string): string {
  return 'file:' + path.replaceAll('\\', '/');
}

async function askIndex(batches: string[][]): Promise<unknown> {
  const r = await powershell(SCRIPT, { input: batches, timeoutMs: 30_000 });
  if (!r.ok) return null;
  try {
    return JSON.parse(r.stdout.trim()) as unknown;
  } catch {
    // Not JSON: the same as no answer.
    return null;
  }
}

const positive = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null;

/** One row of the script's answer as details, or null for a row of another shape. */
function detailsOfRow(row: unknown): { url: string; details: MediaDetails } | null {
  if (!Array.isArray(row) || typeof row[0] !== 'string' || !row[0]) return null;
  const details: MediaDetails = {};
  const duration = positive(row[1]);
  if (duration !== null) details.durationSec = duration / 10_000_000;
  // A picture has an image size, a video a frame size; the Mac's one pixel size covers both.
  const image = [positive(row[2]), positive(row[3])];
  const frame = [positive(row[4]), positive(row[5])];
  const [width, height] = image[0] && image[1] ? image : frame;
  if (width && height) {
    details.width = width;
    details.height = height;
  }
  if (typeof row[6] === 'string' && row[6].trim()) details.device = row[6].trim();
  const authors = positive(row[7]);
  if (authors !== null) details.authors = authors;
  return { url: row[0], details };
}

export interface MediaCheck {
  /** The system to answer for; this one when left out. */
  os?: Os;
  /** Asks the index; Windows Search through PowerShell when left out. */
  query?: IndexQuery;
}

/**
 * The details the Windows Search index holds for each path, keyed by each path exactly as given
 * (two spellings of one file each get its details); a path it holds nothing for is not in the
 * map. Null when the index did not answer (the search service is off, PowerShell failed or ran
 * past 30 s) and always off Windows, so the caller can say why there are no details. Never throws.
 */
export async function indexedDetails(
  paths: string[],
  check: MediaCheck = {}
): Promise<Map<string, MediaDetails> | null> {
  const { os = current, query = askIndex } = check;
  if (os !== 'win32') return null;
  const out = new Map<string, MediaDetails>();
  if (paths.length === 0) return out;
  // Windows compares paths without case, so the index may spell a URL differently from the
  // asking; each answer goes back to every path that named its file, never to the index's spelling.
  const asked = new Map<string, { url: string; paths: Set<string> }>();
  for (const path of paths) {
    const url = indexUrl(path);
    let file = asked.get(url.toLowerCase());
    if (!file) asked.set(url.toLowerCase(), (file = { url, paths: new Set() }));
    file.paths.add(path);
  }
  const urls = [...asked.values()].map((file) => file.url);
  const batches: string[][] = [];
  for (let i = 0; i < urls.length; i += PATHS_PER_QUERY)
    batches.push(urls.slice(i, i + PATHS_PER_QUERY));
  const answer = await query(batches);
  if (!Array.isArray(answer)) return null;
  for (const row of answer) {
    const found = detailsOfRow(row);
    const file = found && asked.get(found.url.toLowerCase());
    if (found && file) for (const path of file.paths) out.set(path, found.details);
  }
  return out;
}
