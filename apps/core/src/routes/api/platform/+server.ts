// What works on this computer: the platform's capability table, so the page can
// hide or explain each feature that does not work here yet.
import { json } from '@sveltejs/kit';
import { macDesktop, voiceControl } from '#lib/server/homes.ts';
import { capabilities } from '@uuli/platform';

export function GET() {
  return json({ ...capabilities(), macDesktop: macDesktop(), voiceControl: voiceControl() });
}
