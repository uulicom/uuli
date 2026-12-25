import type { Front } from './shell.ts';
import type { Strokes } from '#lib/screen/geometry.ts';

// 10 minutes of mono 16 kHz Float32 is 38.4 MB, below the local server's 50 MB limit.
export const HOLD_SECONDS = 600;
export function timeLeft(seconds: number) {
  const left = Math.max(0, Math.ceil(seconds));
  return Math.floor(left / 60) + ':' + String(left % 60).padStart(2, '0');
}

export type Editor = {
  composer?: import('#lib/voice/composer-dictation.ts').ComposerHold;
  id?: string;
  error?: string;
  reason?: string;
};
export type Hold = {
  trace?: string;
  id: number;
  kind: 'agent' | 'dictation';
  target: Front | null;
  editor?: Promise<Editor | null>;
  targetMoved?: boolean;
  draw: boolean;
  released: boolean;
  marks: ReturnType<typeof Promise.withResolvers<Strokes | null>>;
};

export function warpDictation(hold: Pick<Hold, 'target' | 'kind'>) {
  return (
    hold.kind === 'dictation' && hold.target?.bundle === 'dev.warp.Warp-Stable' && !hold.target.own
  );
}

// The Mac shell sends a status byte or mono floats prefixed by their sample rate.
export const micState = {
  opening: 0,
  permission: 1,
  live: 2,
  denied: 3,
  unavailable: 4,
  silent: 5,
  disconnected: 6,
  interrupted: 7,
  retrying: 8,
  partial: 9,
  stalled: 10
} as const;
// Mac status contains no samples. Latency is offset by one to reserve zero
// for "no frames yet". A short response can also come from an older shell.
export function micProgress(bytes: Uint8Array) {
  const flags = bytes[1] ?? 0;
  const latency = (bytes[2] ?? 0) | ((bytes[3] ?? 0) << 8);
  return {
    status: bytes[0] ?? micState.unavailable,
    attempt: flags & 7,
    partial: !!(flags & 8),
    cause: ([undefined, 'retry-stopped', 'retry-stalled', 'retry-silent'] as const)[flags >> 4],
    firstFrame: latency ? latency - 1 : undefined
  };
}

// Only the native recorder can append a Partial byte after the PCM words.
export function recordingPayload(bytes: Uint8Array) {
  const partial = bytes.length >= 9 && bytes.length % 4 === 1 && bytes.at(-1) === micState.partial;
  return { partial, audio: partial ? bytes.subarray(0, -1) : bytes };
}

export function micReason(status: number) {
  return (
    (Object.keys(micState) as (keyof typeof micState)[]).find((key) => micState[key] === status) ??
    'unavailable'
  );
}

export function micMessage(status: number, app: string) {
  switch (status) {
    case micState.permission:
      return 'Allow microphone access when macOS asks, then press the shortcut again.';
    case micState.denied:
      return 'Turn on ' + app + ' in System Settings under Privacy & Security, Microphone.';
    case micState.opening:
      return 'The microphone was still opening. Hold the shortcut again and speak after the higher note.';
    case micState.stalled:
      return 'The microphone stopped sending audio. Check your input and try again.';
    case micState.retrying:
      return 'Still reconnecting. Hold the shortcut until you hear the higher note.';
    case micState.interrupted:
      return 'Microphone startup was interrupted. Hold the shortcut again and wait for the higher note.';
    case micState.disconnected:
      return 'Your microphone disconnected. Reconnect it or choose another beside the mic button.';
    case micState.silent:
      return 'No microphone signal. Check the input device beside the mic button.';
    default:
      return 'Could not open the microphone. Choose another input beside the mic button.';
  }
}

export async function monoSamples(bytes: Uint8Array): Promise<Float32Array> {
  if (bytes.byteLength < 8 || bytes.byteLength % 4 !== 0)
    throw new Error('Incomplete microphone buffer');
  const floats = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
  const rate = floats[0];
  if (!Number.isFinite(rate) || rate < 8000 || rate > 192000) throw new Error('Invalid input rate');
  const samples = floats.subarray(1);
  if (rate === 16000) return samples;
  const off = new OfflineAudioContext(1, Math.ceil((samples.length * 16000) / rate), 16000);
  const source = off.createBufferSource();
  source.buffer = off.createBuffer(1, samples.length, rate);
  source.buffer.getChannelData(0).set(samples);
  source.connect(off.destination);
  source.start();
  return (await off.startRendering()).getChannelData(0);
}

// A follow-up can continue the same spoken chat while the user stays in
// one window. The title is compared locally and never goes to the agent.
export class SpokenThread {
  private previous?: { pid: number; title: string; chat: string; until: number };
  clear() {
    this.previous = undefined;
  }
  remember(pid: number | undefined, title: string, chat: string, now = Date.now()) {
    this.previous = pid && title && chat ? { pid, title, chat, until: now + 120_000 } : undefined;
  }
  take(pid: number | undefined, title: string, now = Date.now()) {
    const previous = this.previous;
    this.clear();
    return previous && previous.pid === pid && previous.title === title && now < previous.until
      ? previous.chat
      : '';
  }
}
