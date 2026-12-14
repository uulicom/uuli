import { MicrophoneError, microphoneStream } from './inputs.ts';

// Spread quiet and loud inputs across the bar, from -65 to -6 dBFS.
function percent(samples: Float32Array) {
  let energy = 0;
  for (const sample of samples) energy += sample * sample;
  const db = 10 * Math.log10(energy / samples.length);
  return Math.round(Math.max(0, Math.min(1, (db + 65) / 59)) * 100);
}

/** Read levels only. No recorder, playback connection or speech recognition. */
export async function openMicMeter(signal: AbortSignal) {
  if (signal.aborted) return;
  const context = new AudioContext();
  let stream: MediaStream | null = null;
  function close() {
    stream?.getTracks().forEach((track) => track.stop());
    if (context.state !== 'closed') void context.close();
  }
  signal.addEventListener('abort', close, { once: true });
  try {
    if (context.state === 'suspended') void context.resume().catch(() => {});
    stream = await microphoneStream(
      { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      () => signal.aborted
    );
    if (!stream) return;
    if (signal.aborted) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }
    const track = stream.getAudioTracks()[0];
    // About 21 ms at 48 kHz, enough to cover a frame at 60 Hz.
    const samples = new Float32Array(1024);
    const analyser = context.createAnalyser();
    analyser.fftSize = samples.length;
    context.createMediaStreamSource(stream).connect(analyser);
    return () => {
      if (!track || track.readyState === 'ended')
        throw new MicrophoneError('Microphone disconnected. Choose another input and try again.');
      analyser.getFloatTimeDomainData(samples);
      return percent(samples);
    };
  } catch (error) {
    signal.removeEventListener('abort', close);
    if (!signal.aborted) close();
    throw error;
  }
}
