import { json } from '@sveltejs/kit';
import { clearReports } from '#lib/server/telemetry.ts';
import { history } from '#lib/server/diagnostics.ts';
import { LIMIT } from '#lib/server/diagnostic-store.ts';
import { choice, bundle, saveReport } from '#lib/server/diagnostic-export.ts';
import type { RequestHandler } from './$types';

const headers = { 'cache-control': 'no-store' };
const fail = (reason: 'unavailable' | 'empty' | 'invalid' | 'write', status: number) =>
  json({ ok: false, reason }, { status, headers });
let working = false;
export const GET: RequestHandler = () => {
  try {
    const db = history();
    return json({ available: !!db, days: 7, bytes: db?.bytes() ?? 0, limit: LIMIT }, { headers });
  } catch {
    return fail('unavailable', 503);
  }
};
export const POST: RequestHandler = async ({ request }) => {
  if (request.headers.get('content-type')?.split(';')[0] !== 'application/json')
    return fail('invalid', 415);
  const selection = choice.safeParse(await request.json().catch(() => null));
  if (!selection.success) return fail('invalid', 400);
  const db = history();
  if (!db || working) return fail('unavailable', 503);
  working = true;
  try {
    if (selection.data.action === 'clear') {
      clearReports();
      db.clear();
      return json({ ok: true }, { headers });
    }
    const report = await bundle(db, selection.data);
    if (!report) return fail('empty', 404);
    const file = await saveReport(report.bytes);
    return json({ ok: true, file, count: report.count }, { headers });
  } catch {
    return fail('write', 500);
  } finally {
    working = false;
  }
};
