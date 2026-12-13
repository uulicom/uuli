import { SETUP_SCRIPT, type SetupStep } from './setup-script.ts';

/** Start a fresh reading on each visit. Prepare only the next clip while the current one
 * plays, so a page change or mute leaves no long queue of model work behind. */
export function narrate(step: SetupStep, makeAudio = (src: string) => new Audio(src)) {
  const clip = (index: number) => makeAudio(`/api/greeting?step=${step}&beat=${index}`);
  let index = 0;
  let current = clip(index);
  let next: HTMLAudioElement | undefined;
  let stopped = false;

  function release(audio: HTMLAudioElement) {
    audio.onended = audio.onplaying = audio.onerror = null;
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
  }

  function forgetGesture() {
    window.removeEventListener('pointerdown', play);
    window.removeEventListener('keydown', play);
  }

  function stop() {
    if (stopped) return;
    stopped = true;
    forgetGesture();
    release(current);
    if (next) release(next);
  }

  function play() {
    forgetGesture();
    if (stopped || current.error) return stop();
    const audio = current;
    audio.onplaying = () => {
      if (!stopped && !next && index + 1 < SETUP_SCRIPT[step].length) {
        next = clip(index + 1);
        next.preload = 'auto';
      }
    };
    audio.onerror = stop;
    audio.onended = () => {
      if (stopped || audio !== current) return;
      if (++index >= SETUP_SCRIPT[step].length) return stop();
      release(audio);
      current = next ?? clip(index);
      next = undefined;
      play();
    };
    void audio.play().catch((error) => {
      if (stopped || audio !== current) return;
      if (error?.name !== 'NotAllowedError') return stop();
      // Some WebViews require the first interaction. Only this page can retry.
      window.addEventListener('pointerdown', play);
      window.addEventListener('keydown', play);
    });
  }

  play();
  return stop;
}
