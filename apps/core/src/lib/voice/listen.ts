// Hold to talk: record from the microphone while held, then hand the core
// 16 kHz mono samples for Whisper on this Mac. Nothing is kept.
export class Listener {
  private stream: MediaStream | null = null;
  private recorder: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private analyser: AnalyserNode | null = null;
  private ctx: AudioContext | null = null;
  private buf = new Uint8Array(512);

  async start(): Promise<void> {
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true }
    });
    this.ctx = new AudioContext();
    const src = this.ctx.createMediaStreamSource(this.stream);
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 512;
    src.connect(this.analyser);
    this.chunks = [];
    this.recorder = new MediaRecorder(this.stream);
    this.recorder.ondataavailable = (e) => e.data.size && this.chunks.push(e.data);
    this.recorder.start(100);
  }

  /** Release the microphone even if the chat closed while permission was pending. */
  cancel() {
    if (this.recorder?.state === 'recording') this.recorder.stop();
    this.stream?.getTracks().forEach((track) => track.stop());
    if (this.ctx && this.ctx.state !== 'closed') void this.ctx.close();
    this.recorder = null;
    this.stream = null;
    this.ctx = null;
    this.chunks = [];
  }

  /** Loudness 0 to 1 while recording, for the pill's meter. */
  level(): number {
    if (!this.analyser) return 0;
    this.analyser.getByteTimeDomainData(this.buf);
    let sum = 0;
    for (const v of this.buf) sum += ((v - 128) / 128) ** 2;
    return Math.min(1, Math.sqrt(sum / this.buf.length) * 4);
  }

  /** Stop, and return what Whisper heard. Throws when the core refuses. */
  async stop(): Promise<string> {
    const rec = this.recorder;
    if (!rec) return '';
    const done = new Promise<void>((r) => (rec.onstop = () => r()));
    rec.stop();
    await done;
    this.stream?.getTracks().forEach((t) => t.stop());
    const blob = new Blob(this.chunks, { type: rec.mimeType });
    this.chunks = [];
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
    return transcribe(rendered.getChannelData(0));
  }
}

/** What Whisper heard in 16 kHz mono samples. Throws when the core refuses, so the page can say so. */
export async function transcribe(samples: Float32Array): Promise<string> {
  const r = await fetch('/api/listen', { method: 'POST', body: samples.slice().buffer });
  if (!r.ok) throw new Error(`/api/listen: ${r.status}`);
  return ((await r.json()) as { text: string }).text;
}
