import { DAY_MS, dayOf } from '@uuli/contract';
import { os, userFolder } from '@uuli/platform';
import { zip, strToU8 } from 'fflate';
import { setImmediate } from 'node:timers/promises';
import { open, lstat, unlink } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { type History, HISTORY_MS } from './diagnostic-store.ts';
import { environment } from './diagnostic-environment.ts';
import { events, type Row } from './diagnostic-events.ts';

const stamp = z.int().nonnegative().max(8640000000000000);
export const choice = z.union([
  z.strictObject({ action: z.literal('clear') }),
  z.strictObject({ action: z.literal('export'), range: z.enum(['day', 'week']) }),
  z
    .strictObject({
      action: z.literal('export'),
      range: z.literal('custom'),
      from: stamp,
      to: stamp
    })
    .refine((c) => c.to > c.from),
  z.strictObject({ action: z.literal('export'), range: z.literal('incident'), request: z.uuidv4() })
]);
type Selection = Exclude<z.infer<typeof choice>, { action: 'clear' }>;
function line(row: Row) {
  const data = Object.entries(row.data)
    .map(([k, v]) => k + '=' + String(v))
    .join(' ');
  return [
    row.at,
    row.level.toUpperCase(),
    row.request.slice(0, 8),
    row.event,
    row.level === 'error' && row.version ? 'v' + row.version : '',
    row.level === 'error' && row.build ? 'build=' + row.build : '',
    data,
    row.reference ?? '',
    ...(row.frames ?? []).map((f) => '\n    at ' + f.file + ':' + f.line + ':' + f.column)
  ]
    .filter(Boolean)
    .join(' ');
}

export async function bundle(db: History, options: Selection, time = Date.now()) {
  const incident = options.range === 'incident' ? db.incident(options.request) : null;
  if (options.range === 'incident' && !incident) return;
  const start =
    options.range === 'custom'
      ? options.from
      : options.range === 'day'
        ? time - DAY_MS
        : time - HISTORY_MS;
  const end =
    options.range === 'custom'
      ? Math.min(options.to, time)
      : incident
        ? Math.min(time, incident + 30000)
        : time;
  const timeline: string[] = [
    'Uuli diagnostic events in UTC. The first eight characters of each request group related events.'
  ];
  const json: string[] = [];
  const app = events['app.start'].parse(environment());
  let match = false;
  let visited = 0;
  for (const row of db.rows(start, end)) {
    if (++visited % 128 === 0) await setImmediate();
    if (options.range === 'incident' && incident) {
      if (row.request === options.request && row.event === 'chat.failed') match = true;
      // Keep the request itself even if it ran longer than the surrounding five minutes.
      if (row.request !== options.request && Date.parse(row.at) < incident - 300000) continue;
    }
    timeline.push(line(row));
    json.push(JSON.stringify(row));
  }
  if (!json.length || (incident && !match)) return;
  const manifest = {
    format: 1,
    exportedAt: new Date(time).toISOString(),
    range: options.range,
    app,
    count: json.length,
    ...(options.range === 'incident' ? { request: options.request } : {})
  };
  const files = {
    'report.json': strToU8(JSON.stringify(manifest, null, 2)),
    'events.jsonl': strToU8(json.join('\n') + '\n'),
    'timeline.txt': strToU8(timeline.join('\n') + '\n')
  };
  const bytes = await new Promise<Uint8Array>((resolve, reject) =>
    zip(files, { level: 4 }, (error, result) => (error ? reject(error) : resolve(result)))
  );
  return { bytes, count: manifest.count };
}

// A filename chosen by the app under Downloads. Do not accept a destination from HTTP.
export async function saveReport(bytes: Uint8Array) {
  const dir = os === 'win32' ? await userFolder('downloads') : join(homedir(), 'Downloads');
  if (!(await lstat(dir)).isDirectory()) throw Error('Downloads unavailable');
  const file =
    'Uuli-diagnostics-' + dayOf(Date.now()) + '-' + randomBytes(4).toString('hex') + '.zip';
  const path = join(dir, file);
  const handle = await open(path, 'wx', 0o600);
  try {
    try {
      await handle.writeFile(bytes);
    } finally {
      await handle.close();
    }
  } catch (e) {
    await unlink(path).catch(() => {});
    throw e;
  }
  return file;
}
