// Only these states cross from the webview. A hold gets a fresh token, unrelated to the
// native shortcut, focused field, chat, screen, or any identifier the user already has.
export const modes = ['agent', 'dictation', 'pill', 'chat', 'voice', 'setup'] as const;
export const signals = ['silent', 'quiet', 'normal', 'high'] as const;
export const states = [
  'shortcut',
  'shortcut-busy',
  'first-frame',
  'retry-stopped',
  'retry-stalled',
  'retry-silent',
  'recovered',
  'retrying',
  'partial',
  'stalled',
  'opening',
  'permission',
  'live',
  'denied',
  'unavailable',
  'silent',
  'disconnected',
  'interrupted',
  'cancelled',
  'timeout',
  'captured',
  'no-speech',
  'decode-failed',
  'transcription-failed',
  'drawing',
  'drawn',
  'drawing-cancelled',
  'drawing-timeout',
  'target-changed',
  'composer-ready',
  'composer-unavailable',
  'composer-inserted',
  'drawing-window',
  'drawing-page',
  'drawing-frame',
  'drawing-scroll',
  'drawing-unavailable',
  'drawing-visible',
  'drawing-empty',
  'window-applied',
  'window-blocked',
  'window-mismatch',
  'window-unsupported',
  'window-limited',
  'window-ambiguous',
  'window-missing',
  'window-permission',
  'window-failed',
  'launch-opened',
  'launch-suggested',
  'launch-missing',
  'launch-ambiguous',
  'launch-blocked',
  'launch-failed',
  'launch-bridge-failed',
  'playing',
  'paused',
  'completed',
  'playback-failed',
  'waiting-for-gesture',
  'display-count',
  'unverified',
  'insert-failed'
] as const;
export type VoiceMode = (typeof modes)[number];
export type VoiceState = (typeof states)[number];

export function voiceID(): string | undefined {
  try {
    if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window)
      return crypto.randomUUID();
  } catch {
    /* Missing browser support never blocks recording. */
  }
}

export function voiceHeaders(id?: string): Record<string, string> {
  return id ? { 'x-uuli-voice': id } : {};
}

// One peak band per completed clip. No sequence of levels or individual samples leaves here.
export function signalBand(samples: Float32Array) {
  let peak = 0;
  for (let i = 0; i < samples.length; i++) peak = Math.max(peak, Math.abs(samples[i]));
  return peak < 0.000001 ? 'silent' : peak < 0.01 ? 'quiet' : peak < 0.95 ? 'normal' : 'high';
}

export function voiceState(
  id: string | undefined,
  mode: VoiceMode,
  reason: VoiceState,
  details?: { ms?: number; signal?: (typeof signals)[number]; displays?: number }
) {
  if (!id || !modes.includes(mode) || !states.includes(reason)) return;
  try {
    const { ms, signal, displays } = details ?? {};
    const body = JSON.stringify({
      mode,
      reason,
      ms: typeof ms === 'number' ? Math.round(ms) : undefined,
      signal: signal && signals.includes(signal) ? signal : undefined,
      displays: typeof displays === 'number' ? displays : undefined
    });
    void fetch('/api/diagnostics/voice', {
      method: 'POST',
      headers: { ...voiceHeaders(id), 'content-type': 'application/json' },
      body,
      keepalive: true
    }).catch(() => {});
  } catch {
    /* A report never holds up the user's action. */
  }
}
