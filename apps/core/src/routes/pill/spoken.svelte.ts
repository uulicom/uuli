// The Mac profile owns the choice. Audio and in-flight requests live only in this window.
export class SpokenReplies {
  enabled = $state(false);
  busy = $state(false);
  error = $state('');
  private context?: AudioContext;
  private request?: AbortController;
  private source?: AudioBufferSourceNode;
  private timer?: ReturnType<typeof setTimeout>;

  private chosen = false;
  restore(on: boolean) {
    // A late ready reply must not undo a click. Start no audio at launch.
    if (!this.chosen) this.enabled = on;
  }

  setEnabled(on: boolean) {
    this.chosen = true;
    this.stop();
    this.enabled = on;
    if (!on) {
      void this.context?.close().catch(() => {});
      this.context = undefined;
      return;
    }
    try {
      const context = (this.context ??= new AudioContext());
      void context.resume().catch(() => {
        if (this.context === context) this.unavailable();
      });
    } catch {
      this.unavailable();
    }
  }

  private unavailable() {
    this.stop();
    void this.context?.close().catch(() => {});
    this.context = undefined;
    this.error = 'Uuli couldn’t start audio. Press Read aloud to try again.';
  }

  // Stop immediately when the microphone opens, even if audio is still being made.
  stop() {
    clearTimeout(this.timer);
    this.request?.abort();
    this.request = undefined;
    if (this.source) {
      this.source.onended = null;
      this.source.disconnect();
      this.source.stop();
      this.source = undefined;
    }
    this.busy = false;
    this.error = '';
  }

  async play(script: string) {
    this.stop();
    const text = script.trim().slice(0, 1200);
    if (!this.enabled || !text) return;
    let context: AudioContext;
    try {
      context = this.context ??= new AudioContext();
    } catch {
      return this.unavailable();
    }
    const { signal } = (this.request = new AbortController());
    this.busy = true;
    const failed = () => {
      if (signal.aborted) return;
      this.stop();
      this.error = 'Uuli couldn’t read this reply aloud. You can still read it here.';
    };
    this.timer = setTimeout(failed, 45_000);
    try {
      if (context.state !== 'running') await context.resume();
      if (signal.aborted) return;
      const response = await fetch('/api/speak', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text, localOnly: true }),
        signal
      });
      if (signal.aborted) return;
      if (response.status === 204) return this.stop();
      if (!response.ok || !response.headers.get('content-type')?.startsWith('audio/wav'))
        return failed();
      const bytes = await response.arrayBuffer();
      if (signal.aborted) return;
      const audio = await context.decodeAudioData(bytes);
      if (signal.aborted) return;
      if (context.state !== 'running') return failed();
      const source = context.createBufferSource();
      source.buffer = audio;
      source.connect(context.destination);
      source.onended = () => {
        if (!signal.aborted) this.stop();
      };
      source.start();
      this.source = source;
      clearTimeout(this.timer);
      this.timer = setTimeout(failed, audio.duration * 1000 + 5000);
    } catch {
      failed();
    }
  }
}
