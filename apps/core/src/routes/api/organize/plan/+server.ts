import { json } from '@sveltejs/kit';
import { planForThisMac, planView } from '#lib/server/organize/plan.ts';

/** A cleanup plan for the everyday folders the user picked. Reads names, sizes and dates only. */
export async function GET() {
  return json(planView(await planForThisMac()));
}
