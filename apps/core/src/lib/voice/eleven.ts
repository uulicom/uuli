// The core uses Pocket TTS locally, or ElevenLabs if selected in Settings.
// Shaped as the reveal player's `RevealVoice`: a clip can pause and resume,
// and `play()` after `stop()` starts it over.
import { voiceHeaders, voiceID, voiceState } from './diagnostics.ts';
import type { ScriptBeat } from '@uuli/contract';
import type { RevealClip, RevealVoice } from '#lib/reveal/voice.ts';

async function speech(text: string, trace?: string) {
  const r = await fetch('/api/speak', {
    method: 'POST',
    headers: { ...voiceHeaders(trace), 'content-type': 'application/json' },
    body: JSON.stringify({ text })
  });
  // 204: every sentence named a covered thing, so there is nothing to say.
  if (!r.ok || r.status === 204 || r.headers.get('content-type')?.includes('application/json'))
    return null;
  return r;
}

async function clipFor(
  text: string,
  reportFailure: boolean,
  trace?: string
): Promise<RevealClip | null> {
  const r = await speech(text, trace);
  if (!r) return null;
  const url = URL.createObjectURL(await r.blob());
  const audio = new Audio(url);
  audio.addEventListener('loadeddata', () => URL.revokeObjectURL(url), { once: true });
  audio.addEventListener('error', () => URL.revokeObjectURL(url), { once: true });
  audio.preload = 'auto';
  await new Promise<void>((res) => {
    audio.addEventListener('loadedmetadata', () => res(), { once: true });
    audio.addEventListener('error', () => res(), { once: true });
  });
  if (audio.error) {
    voiceState(trace, 'voice', 'playback-failed');
    return null;
  }
  let ended: ((played: boolean) => void) | null = null;
  const finish = (played = true) => {
    const done = ended;
    ended = null;
    if (done && !played) voiceState(trace, 'voice', 'playback-failed');
    done?.(played);
  };
  audio.addEventListener('playing', () => voiceState(trace, 'voice', 'playing'));
  audio.addEventListener('ended', () => {
    voiceState(trace, 'voice', 'completed');
    finish();
  });
  audio.addEventListener('error', () => finish(false));
  return {
    durationMs: Number.isFinite(audio.duration) ? audio.duration * 1000 : 3000,
    async play() {
      finish();
      audio.currentTime = 0;
      const over = new Promise<boolean>((res) => (ended = res));
      await audio.play().catch(() => finish(false));
      if (!(await over) && reportFailure) throw Error('Audio playback failed');
    },
    stop() {
      audio.pause();
      audio.currentTime = 0;
      // Whoever awaits play() is released, as if the speech had ended.
      finish();
    },
    pause() {
      voiceState(trace, 'voice', 'paused');
      audio.pause();
    },
    resume() {
      void audio.play().catch(() => finish(false));
    }
  };
}

/** Uuli's voice for the reveal and for answers. A failed beat returns null and is paced silently. */
export function elevenVoice(): RevealVoice {
  // A reveal has one user gesture, even if the first clip needs a model download.
  // Keep that audio context for the whole reveal. Chat reads still use individual clips.
  let context: AudioContext | undefined;
  let activated = false;
  return {
    activate() {
      activated = true;
      try {
        context ??= new AudioContext();
        void context.resume().catch(() => {});
      } catch {
        // An unavailable Web Audio implementation can still play a media element.
      }
    },
    close() {
      void context?.close().catch(() => {});
      context = undefined;
    },
    async prepare(beat: ScriptBeat) {
      const trace = voiceID();
      try {
        if (!context) return await clipFor(beat.text, activated, trace);
        const ctx = context;
        const r = await speech(beat.text, trace);
        if (!r || ctx.state === 'closed') return null;
        return bufferedClip(ctx, await ctx.decodeAudioData(await r.arrayBuffer()), trace);
      } catch {
        voiceState(trace, 'voice', 'playback-failed');
        return null;
      }
    }
  };
}

function bufferedClip(ctx: AudioContext, buffer: AudioBuffer, trace?: string): RevealClip {
  let source: AudioBufferSourceNode | undefined;
  let offset = 0;
  let started = 0;
  let done: (() => void) | undefined;
  let failed: (() => void) | undefined;
  function stopSource() {
    if (!source) return;
    source.onended = null;
    source.stop();
    source.disconnect();
    source = undefined;
  }
  function stop() {
    stopSource();
    offset = 0;
    done?.();
    done = failed = undefined;
  }
  function start() {
    try {
      if (ctx.state !== 'running') throw Error('Audio is suspended');
      const node = ctx.createBufferSource();
      node.buffer = buffer;
      node.connect(ctx.destination);
      node.onended = () => {
        if (source === node) {
          voiceState(trace, 'voice', 'completed');
          stop();
        }
      };
      started = ctx.currentTime;
      node.start(0, offset);
      source = node;
      voiceState(trace, 'voice', 'playing');
    } catch (error) {
      voiceState(trace, 'voice', 'playback-failed');
      throw error;
    }
  }
  return {
    durationMs: buffer.duration * 1000,
    async play() {
      stop();
      start();
      await new Promise<void>((resolve, reject) => {
        done = resolve;
        failed = reject;
      });
    },
    pause() {
      if (!source) return;
      voiceState(trace, 'voice', 'paused');
      offset += ctx.currentTime - started;
      stopSource();
    },
    resume() {
      if (!done || source) return;
      try {
        start();
      } catch {
        failed?.();
        stop();
      }
    },
    stop
  };
}
