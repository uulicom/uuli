import { error, json } from '@sveltejs/kit';
import { openItem } from '@uuli/platform';
import { z } from 'zod';
import { record } from '#lib/server/diagnostics.ts';
import { getSet } from '#lib/server/live/changes.ts';
import {
  proposePreview,
  resultCopy,
  resultItem,
  resultVersion,
  workflowResults
} from '#lib/server/workflows/results.ts';

const noStore = { headers: { 'cache-control': 'private, no-store' } };
const id = z.string().min(1).max(160);
const body = z.discriminatedUnion('action', [
  z.strictObject({ action: z.enum(['preview', 'static', 'help']), line: id, task: id }),
  z.strictObject({ action: z.enum(['restart', 'stop']), line: id, task: id, control: id }),
  z.strictObject({ action: z.literal('folder'), line: id, task: id }),
  z.strictObject({ action: z.literal('review'), line: id, task: id, file: z.string().min(1) }),
  z.strictObject({ action: z.literal('copy'), line: id, set: id, item: id, version: id })
]);

export async function GET({ params, url }) {
  const line = url.searchParams.get('line');
  if (!line) error(400);
  return json(await workflowResults(params.id, line), noStore);
}

// The folder and export source resolve from the host's records. A parent
// result cannot undo, apply, merge or otherwise change a working copy.
export async function POST({ params, request }) {
  const parsed = body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) error(400);
  const data = parsed.data;
  if (data.action === 'copy') {
    if (request.headers.get('x-uuli-save') !== 'creation') error(400);
    let ok = false;
    try {
      const { saveOutputCopy } = await import('#lib/server/creations.ts');
      const set = getSet(data.set);
      const item = set && (await resultItem(params.id, data.line, set, data.item));
      if (!item || resultVersion(item) !== data.version)
        error(409, 'This file has changed. Refresh the files and try again.');
      const copy = await saveOutputCopy(params.id, data.line, item);
      ok = true;
      return json(copy, noStore);
    } finally {
      record('file.reuse', { outcome: ok ? 'ready' : 'unavailable' });
    }
  }
  if (
    data.action === 'preview' ||
    data.action === 'static' ||
    data.action === 'restart' ||
    data.action === 'stop'
  ) {
    const { controlPreview } = await import('#lib/server/live/result-preview.ts');
    const status = await controlPreview(
      params.id,
      data.line,
      data.task,
      data.action,
      'control' in data ? data.control : undefined
    );
    record('chat.preview', {
      step: 'dev-server',
      outcome:
        status === 'ready'
          ? 'ready'
          : status === 'stopped' || status === 'declined'
            ? 'cancelled'
            : status === 'busy'
              ? 'retry'
              : 'failed',
      reason: 'request'
    });
    return json({ status }, noStore);
  }
  if (data.action === 'help') {
    return json({ status: await proposePreview(params.id, data.line, data.task) }, noStore);
  }
  if (data.action === 'folder') {
    const copy = await resultCopy(params.id, data.line, data.task);
    return json({ ok: !!copy?.folder && (await openItem(copy.folder)) === true }, noStore);
  }
  if (data.action !== 'review') error(400);
  const copy = await resultCopy(params.id, data.line, data.task, data.file);
  return json({ patch: copy?.patch, saved: copy?.saved }, noStore);
}
