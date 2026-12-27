import { error, json } from '@sveltejs/kit';
import { reviewFeedback } from '#lib/server/live/review-feedback.ts';
export async function POST({ params, request }) {
  if (request.headers.get('content-type')?.split(';')[0] !== 'application/json') error(415);
  try {
    const { rows } = await reviewFeedback(params.id, await request.json());
    return json({ rows }, { headers: { 'cache-control': 'no-store' } });
  } catch {
    error(409, 'Check the open review and your work session before trying again.');
  }
}
