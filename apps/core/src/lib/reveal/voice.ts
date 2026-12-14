import type { ScriptBeat } from '@uuli/contract';

/**
 * The reveal's voice, as the player sees it. The player never knows who speaks
 * (ElevenLabs, the system voice, nothing): it asks for a clip per beat, plays
 * it, and paces the captions from the clip's length.
 */
export interface RevealVoice {
  /** Called synchronously on the sound button so the web view can allow delayed speech. */
  activate?(): void;
  close?(): void;
  /**
   * Make the clip for one beat. Called for the next beat while the current one
   * plays, so a slow answer costs nothing the listener can hear. `null` (or a
   * rejection) means "no voice for this beat": the player paces it from the
   * word count instead.
   */
  prepare(beat: ScriptBeat): Promise<RevealClip | null>;
}

export interface RevealClip {
  /** How long the speech runs. Captions are spread across this. */
  durationMs: number;
  /**
   * Start from the beginning; resolves when the speech has ended. The player
   * may call it again after `stop()` (a replay, or a resume when the clip
   * cannot pause), and expects it to start over.
   */
  play(): Promise<void>;
  stop(): void;
  /**
   * Optional. With both, Space pauses mid-sentence and picks up where it
   * stopped. Without them the player stops the clip and replays the beat on
   * resume.
   */
  pause?(): void;
  resume?(): void;
}

/** Reading pace with the sound off: about 2.6 words a second. */
const WORDS_PER_SECOND = 2.6;

export function splitWords(text: string): string[] {
  return text.trim().split(/\s+/).filter(Boolean);
}

/** How long a beat's words take to say (or to read) when no clip sets the length. */
export function paceMs(text: string): number {
  const words = splitWords(text);
  // A sentence end is a breath, so it costs time a word count alone would miss.
  const stops = words.filter((w) => /[.?!:]$/.test(w)).length;
  return Math.round((words.length / WORDS_PER_SECOND) * 1000 + Math.max(0, stops - 1) * 280);
}

/**
 * When each word starts, as a share (0 to 1) of the speech. A clip gives a
 * length but no word timings, so they are estimated: longer words take longer,
 * and a full stop or comma holds the next word back a little.
 */
export function wordStarts(words: string[]): number[] {
  const cost = words.map((w) => {
    const letters = w.replace(/[^\p{L}\p{N}]/gu, '').length;
    const pause = /[.?!]$/.test(w) ? 3.2 : /[,:;]$/.test(w) ? 1.6 : 0;
    return 2 + Math.min(letters, 10) * 0.55 + pause;
  });
  const total = cost.reduce((a, b) => a + b, 0) || 1;
  const starts: number[] = [];
  let at = 0;
  for (const c of cost) {
    starts.push(at / total);
    at += c;
  }
  return starts;
}

/**
 * A voice that says nothing, for development and tests: every beat gets a clip
 * of the paced length, so the whole
 * voice path (prepare ahead, play, pause, resume) runs without a sound.
 */
export function silentVoice(delayMs = 0): RevealVoice {
  return {
    async prepare(beat) {
      if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
      const durationMs = paceMs(beat.text);
      let startedAt = 0;
      let pausedAt = 0;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let done: (() => void) | undefined;
      const elapsed = () => (pausedAt || performance.now()) - startedAt;
      const arm = () => {
        clearTimeout(timer);
        timer = setTimeout(
          () => {
            startedAt = 0;
            done?.();
          },
          Math.max(0, durationMs - elapsed())
        );
      };
      return {
        durationMs,
        play() {
          startedAt = performance.now();
          pausedAt = 0;
          return new Promise<void>((resolve) => {
            done = resolve;
            arm();
          });
        },
        stop() {
          clearTimeout(timer);
          startedAt = 0;
          done?.();
        },
        pause() {
          if (!startedAt || pausedAt) return;
          pausedAt = performance.now();
          clearTimeout(timer);
        },
        resume() {
          if (!pausedAt) return;
          startedAt += performance.now() - pausedAt;
          pausedAt = 0;
          arm();
        }
      };
    }
  };
}
