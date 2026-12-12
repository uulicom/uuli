// The UI is a single-page app inside the app's window; the server routes do the work.
import { platform } from '#lib/platform.svelte.ts';

export const ssr = false;

// What works on this computer, read once before the first screen draws, so no control shows
// as offered and then greys out.
export async function load({ fetch }) {
  await platform.load(fetch);
}
