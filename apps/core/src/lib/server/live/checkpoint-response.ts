import { json } from '@sveltejs/kit';
import { CheckpointError } from './checkpoint-space.ts';

export async function checkpointResponse(read: () => Promise<unknown>) {
  const headers = { 'cache-control': 'no-store' };
  try {
    return json(await read(), { headers });
  } catch (e) {
    return json(
      {
        message:
          e instanceof CheckpointError
            ? e.message
            : 'Uuli couldn’t verify this checkout. Refresh the review and try again.'
      },
      { status: 409, headers }
    );
  }
}
