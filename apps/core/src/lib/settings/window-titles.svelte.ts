// "Note window titles", for the screens that show it: the switch in Settings and the one-time offer
// on Your day. On Windows and Linux: the Mac's yes is its Accessibility grant, so on the Mac neither screen
// shows it and nothing here is asked.
import { platform } from '#lib/platform.svelte.ts';
import { toast } from '#lib/ui/toast.svelte.ts';

/** The person's answer; `answered` is null until it has been read, so nothing shows too soon. */
export const titles = $state<{ answered: boolean | null; on: boolean }>({
  answered: null,
  on: false
});

/** Where noted titles go, said the same way wherever the person is asked. */
export const whereTitlesGo = (computer: string) =>
  `Kept on this ${computer}, and sent to your AI only with a question about your day.`;

/** True on systems where Uuli asks for window titles itself. */
export const asksForTitles = () => platform.os !== 'darwin' && platform.can('watch-window-titles');

export async function readTitles() {
  if (!asksForTitles()) return;
  try {
    const r = await fetch('/api/window-titles');
    if (r.ok) Object.assign(titles, (await r.json()) as { answered: boolean; on: boolean });
  } catch {
    // The core is restarting: nothing shows, and the watcher reads no title without a yes.
  }
}

/** Keeps the answer. If it could not be kept, says so and shows the answer that stands. */
export async function answerTitles(on: boolean) {
  const r = await fetch('/api/window-titles', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ on })
  }).catch(() => null);
  if (r?.ok) {
    Object.assign(titles, { answered: true, on });
    return;
  }
  toast('Could not save that. Try again in a moment.');
  await readTitles();
}
