import { error, json } from '@sveltejs/kit';
import { chatDebugOn, readTrace } from '#lib/server/chat/debug.ts';

/** What one answer's turn saw, only while the debug switch is on and a trace was kept. */
export async function GET({ params }) {
  if (!(await chatDebugOn())) error(404, 'The chat debug switch is off');
  const trace = await readTrace(params.id, params.message);
  if (!trace) error(404, 'No trace for this answer');
  return json(trace);
}
