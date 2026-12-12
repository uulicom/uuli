// The core uses Pocket TTS locally, or ElevenLabs if selected in Settings.
// Shaped as the reveal player's `RevealVoice`: a clip can pause and resume,
// and `play()` after `stop()` starts it over.
import type { ScriptBeat } from '@uuli/contract';
import type { RevealClip, RevealVoice } from '#lib/reveal/voice.ts';

async function clipFor(text: string): Promise<RevealClip | null> {
  const r = await fetch('/api/speak', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text })
  });
  // 204: every sentence named a covered thing, so there is nothing to say.
  if (!r.ok || r.status === 204 || r.headers.get('content-type')?.includes('application/json'))
    return null;
  const url = URL.createObjectURL(await r.blob());
  const audio = new Audio(url);
  audio.addEventListener('loadeddata', () => URL.revokeObjectURL(url), { once: true });
  audio.addEventListener('error', () => URL.revokeObjectURL(url), { once: true });
  audio.preload = 'auto';
  await new Promise<void>((res) => {
    audio.addEventListener('loadedmetadata', () => res(), { once: true });
    audio.addEventListener('error', () => res(), { once: true });
  });
  if (audio.error) return null;
  let ended: (() => void) | null = null;
  const finish = () => {
    const done = ended;
    ended = null;
    done?.();
  };
  audio.addEventListener('ended', finish);
  audio.addEventListener('error', finish);
  return {
    durationMs: Number.isFinite(audio.duration) ? audio.duration * 1000 : 3000,
    async play() {
      finish();
      audio.currentTime = 0;
      const over = new Promise<void>((res) => (ended = res));
      await audio.play().catch(() => finish());
      await over;
    },
    stop() {
      audio.pause();
      audio.currentTime = 0;
      // Whoever awaits play() is released, as if the speech had ended.
      finish();
    },
    pause() {
      audio.pause();
    },
    resume() {
      void audio.play();
    }
  };
}

/** Uuli's voice for the reveal and for answers. A failed beat returns null and is paced silently. */
export function elevenVoice(): RevealVoice {
  return {
    async prepare(beat: ScriptBeat) {
      try {
        return await clipFor(beat.text);
      } catch {
        return null;
      }
    }
  };
}
