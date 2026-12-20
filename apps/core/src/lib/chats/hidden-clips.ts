import { openClips, type Clip } from './video-frames.ts';

// Keep only tickets already issued to mounted cards. Neither hiding nor
// showing a player can contact the original host.
const hidden = new Map<Clip, () => void>();

export function hidePlayer(clip: Clip, remove: () => void) {
  if (openClips.get(clip.url) !== clip || hidden.has(clip)) throw Error();
  const controller = new AbortController();
  function cancel() {
    if (controller.signal.aborted) return;
    controller.abort();
    clearTimeout(timer);
    hidden.delete(clip);
  }
  function expire() {
    if (controller.signal.aborted) return;
    cancel();
    if (openClips.get(clip.url) === clip) remove();
  }
  const timer = setTimeout(expire, 60 * 60 * 1000);
  hidden.set(clip, expire);
  const inChat = [...hidden.keys()].filter((entry) => entry.chat === clip.chat);
  if (inChat.length > 3) hidden.get(inChat[0])?.();

  // Align the server's idle timer, or clear a ticket that already expired.
  void fetch(clip.url, {
    method: 'HEAD',
    mode: 'same-origin',
    redirect: 'error',
    cache: 'no-store',
    signal: controller.signal
  })
    .then((response) => {
      if (!response.ok) expire();
    })
    .catch(expire);
  return cancel;
}
