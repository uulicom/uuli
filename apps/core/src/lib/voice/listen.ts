import type { Os } from '@uuli/platform';
import { signalBand, voiceHeaders, voiceID, voiceState } from './diagnostics.ts';
import { microphoneStream } from './inputs.ts';
import { hasSpeech } from './speech.ts';

// A soft rising fifth. The first note is the press, the second is live input.
// Only the speaker output gets the notes. The recorder takes the mic stream directly.
function note(ctx: BaseAudioContext, hz: number, at: number) {
  const tone = ctx.createOscillator();
  const volume = ctx.createGain();
  tone.frequency.value = hz;
  volume.gain.setValueAtTime(0, at);
  volume.gain.linearRampToValueAtTime(0.075, at + 0.012);
  volume.gain.exponentialRampToValueAtTime(0.0001, at + 0.23);
  tone.connect(volume);
  volume.connect(ctx.destination);
  tone.start(at);
  tone.stop(at + 0.24);
}

/** The model can revise a word as it hears the next one. Only the final pass uses the entire recording. */
class Preview {
  private abort = new AbortController();
  private pending = false;
  private next = Infinity;
  private from = 0;
  private prefix = '';

  private show: (words: string) => void;

  constructor(show: (words: string) => void) {
    this.show = show;
  }

  ready() {
    this.next = performance.now() + 800;
  }

  cancel() {
    this.abort.abort();
  }

  async update(chunks: Blob[], type: string) {
    const { signal } = this.abort;
    if (signal.aborted || this.pending || performance.now() < this.next) return;
    this.next = performance.now() + 850;
    this.pending = true;
    try {
      // WebKit's fragments share a header. Decode a snapshot without interrupting capture.
      const bytes = await new Blob(chunks, { type }).arrayBuffer();
      const decoded = await new OfflineAudioContext(1, 1, 16000).decodeAudioData(bytes);
      const samples = decoded.getChannelData(0).subarray(this.from);
      if (signal.aborted || !hasSpeech(samples, 9)) return;
      const heard = (await transcribe(samples, { signal, preview: true })).trim();
      // On a fragment of a syllable the model can loop on the same word.
      if (signal.aborted || !heard || heard.length > 48 * Math.max(1, samples.length / 16000))
        return;
      const words = this.prefix + heard;
      this.show(words);
      if (samples.length >= 12 * 16000) {
        this.prefix = words + ' ';
        this.from = decoded.length;
      }
    } catch {
      // A fragment may be incomplete. Retry with the next snapshot.
    } finally {
      this.pending = false;
    }
  }
}

// Record from the microphone, then hand the core
// 16 kHz mono samples for transcription on this computer. Nothing is kept.
export class Listener {
  private trace?: string;
  private readonly linux: boolean;

  constructor(os?: Os) {
    this.linux = os === 'linux';
  }
  private mode: 'chat' | 'pill' = 'chat';
  private stream: MediaStream | null = null;
  private recorder: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private analyser: AnalyserNode | null = null;
  private ctx: AudioContext | null = null;
  private buf = new Float32Array(1024);
  private cancelled = false;
  private readyNoteAt: number | null = null;
  private preview: Preview | null = null;

  async start(mode: 'chat' | 'pill' = 'chat', preview?: (words: string) => void): Promise<void> {
    // The pill doesn't play a reply. Skip the call filters and their startup time.
    const direct = mode === 'pill';
    const request = microphoneStream(
      direct
        ? {
            channelCount: 1,
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: false
          }
        : { channelCount: 1, echoCancellation: true, noiseSuppression: true },
      () => this.cancelled
    );
    if (direct) {
      // Start audio in the press itself, while the Mac is opening the microphone.
      try {
        this.ctx = new AudioContext();
        if (this.ctx.state === 'suspended') void this.ctx.resume().catch(() => {});
        const now = this.ctx.currentTime;
        note(this.ctx, 523.25, now);
        this.readyNoteAt = now + 0.14;
      } catch {
        // Sound output is optional. Keep the pending mic request.
      }
    }
    this.trace = voiceID();
    this.mode = mode;
    const started = performance.now();
    voiceState(this.trace, mode, 'opening');
    const stream = await request.catch((error: unknown) => {
      voiceState(
        this.trace,
        mode,
        error instanceof DOMException && error.name === 'NotAllowedError' ? 'denied' : 'unavailable'
      );
      throw error;
    });
    if (!stream) return;
    if (this.cancelled) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }
    this.stream = stream;
    // Capture the first available samples before setting up the level meter.
    this.chunks = [];
    // WebKitGTK can report a working default recorder but return no bytes
    // without an AAC encoder. Opus is available with GStreamer's base plugins.
    const opus = 'audio/webm;codecs=opus';
    this.recorder =
      this.linux && MediaRecorder.isTypeSupported(opus)
        ? new MediaRecorder(stream, { mimeType: opus })
        : new MediaRecorder(stream);
    if (direct && preview) this.preview = new Preview(preview);
    this.recorder.ondataavailable = (e) => {
      if (!e.data.size) return;
      this.chunks.push(e.data);
      void this.preview?.update(this.chunks, e.data.type);
    };
    this.recorder.start(100);
    voiceState(this.trace, mode, 'live', { ms: performance.now() - started });
    this.ctx ??= new AudioContext();
    const src = this.ctx.createMediaStreamSource(stream);
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = this.buf.length;
    src.connect(this.analyser);
    if (direct && this.ctx.state === 'suspended') void this.ctx.resume().catch(() => {});
  }

  /** The pill calls this when its meter first sees input, even on a slow start. */
  signalReady() {
    this.preview?.ready();
    if (!this.ctx || this.readyNoteAt === null) return;
    const at = Math.max(this.ctx.currentTime, this.readyNoteAt);
    this.readyNoteAt = null;
    try {
      note(this.ctx, 783.99, at);
    } catch {
      // The visual indicator still works if audio output is unavailable.
    }
  }

  /** Release the microphone even if the chat closed while permission was pending. */
  cancel() {
    if (!this.cancelled) voiceState(this.trace, this.mode, 'cancelled');
    this.cancelled = true;
    this.preview?.cancel();
    if (this.recorder) this.recorder.ondataavailable = null;
    if (this.recorder?.state === 'recording') this.recorder.stop();
    this.stream?.getTracks().forEach((track) => track.stop());
    if (this.ctx && this.ctx.state !== 'closed') void this.ctx.close();
    this.recorder = null;
    this.stream = null;
    this.ctx = null;
    this.analyser = null;
    this.chunks = [];
  }

  /** Loudness 0 to 1 while recording, for the pill's meter. */
  level(): number {
    if (!this.analyser) return 0;
    // Use floats so a quiet room is distinguishable from the initial all-zero buffers.
    this.analyser.getFloatTimeDomainData(this.buf);
    let sum = 0;
    for (const v of this.buf) sum += v * v;
    return Math.min(1, Math.sqrt(sum / this.buf.length) * 4);
  }

  /** Stop, and return the final transcript. Throws when the core refuses. */
  async stop(dictation = false): Promise<string> {
    this.preview?.cancel();
    const rec = this.recorder;
    if (!rec) return '';
    const done = new Promise<void>((r) => (rec.onstop = () => r()));
    rec.stop();
    await done;
    this.stream?.getTracks().forEach((t) => t.stop());
    const blob = new Blob(this.chunks, { type: rec.mimeType });
    this.chunks = [];
    // Some media backends never settle decodeAudioData for an empty recording.
    if (!blob.size) {
      await this.ctx!.close();
      this.ctx = null;
      this.analyser = null;
      return '';
    }
    const decoded = await this.ctx!.decodeAudioData(await blob.arrayBuffer());
    await this.ctx!.close();
    this.ctx = null;
    this.analyser = null;
    const frames = Math.ceil(decoded.duration * 16000);
    const off = new OfflineAudioContext(1, frames, 16000);
    const src = off.createBufferSource();
    src.buffer = decoded;
    src.connect(off.destination);
    src.start();
    const rendered = await off.startRendering();
    const samples = rendered.getChannelData(0);
    const speech = hasSpeech(samples);
    if (this.trace)
      voiceState(this.trace, this.mode, speech ? 'captured' : 'no-speech', {
        signal: signalBand(samples)
      });
    return speech ? transcribe(samples, { dictation, trace: this.trace }) : '';
  }
}

export class SpeechModelError extends Error {
  constructor(message = 'Check your dictation model in Settings → Voice & desktop.') {
    super(message);
  }
}

/** Transcribe 16 kHz mono samples. Throws when the core refuses, so the page can say so. */
export async function transcribe(
  samples: Float32Array,
  {
    signal,
    dictation = false,
    preview = false,
    trace
  }: { signal?: AbortSignal; dictation?: boolean; preview?: boolean; trace?: string } = {}
): Promise<string> {
  // Give the model a quiet lead-in when speech is already present at the start.
  // This only pads the model input. Recording and the preview never wait for it.
  const lead = samples.subarray(0, 160).some((v) => Math.abs(v) > 0.003) ? 1600 : 0;
  const audio = new Float32Array(lead + samples.length);
  audio.set(samples, lead);
  const path = preview
    ? '/api/listen?mode=preview'
    : dictation
      ? '/api/listen?mode=dictation'
      : '/api/listen';
  const r = await fetch(path, {
    method: 'POST',
    headers: voiceHeaders(trace),
    body: audio.buffer,
    signal
  });
  if (r.status === 202) throw new SpeechModelError((await r.json()).message);
  if (r.status === 503) throw new SpeechModelError();
  if (!r.ok) throw new Error(`/api/listen: ${r.status}`);
  return ((await r.json()) as { text: string }).text;
}
