import { error, json } from '@sveltejs/kit';
import { z } from 'zod';
import { assist } from '#lib/server/connections/assist.ts';
export async function POST({ request }) {
  try {
    return json(
      await assist(
        z
          .string()
          .trim()
          .min(1)
          .max(500)
          .parse((await request.json()).question),
        request.signal
      )
    );
  } catch {
    error(422);
  }
}
