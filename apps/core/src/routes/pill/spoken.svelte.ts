// The Mac profile owns the choice. Audio and in-flight requests live only in this window.
export class SpokenReplies {
  enabled = $state(false);
  busy = $state(false);
  error = $state('');
  private context?: AudioContext;
  private request?: AbortController;
  private source?: AudioBufferSourceNode;
  private timer?: ReturnType<typeof setTimeout>;

  private audio = new Map<string, AudioBuffer>();
  private finished?: (ended: boolean) => void;
  forget() {
    this.stop();
    this.audio.clear();
  }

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
      this.audio.clear();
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
  stop(ended = false) {
    this.finished?.(ended);
    this.finished = undefined;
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

  async narrate(script: string, exchange?: string) {
    const source = await this.play(script, exchange);
    if (!source || source !== this.source) return false;
    return new Promise<boolean>((resolve) => {
      this.finished = resolve;
    });
  }

  async play(script: string, exchange?: string) {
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
    const failed = (message?: string) => {
      if (signal.aborted) return;
      this.stop();
      this.error = message ?? 'Uuli couldn’t read this reply aloud. You can still read it here.';
    };
    this.timer = setTimeout(failed, 45_000);
    try {
      if (context.state !== 'running') await context.resume();
      if (signal.aborted) return;
      let audio = this.audio.get(text);
      if (!audio) {
        const response = await fetch('/api/speak', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ text, localOnly: true, exchange }),
          signal
        });
        if (signal.aborted) return;
        if (response.status === 204) return this.stop();
        if (
          response.headers.get('content-type')?.startsWith('application/json') &&
          (await response.json())?.unavailable === true
        )
          return failed('The local voice is unavailable. Check the voice download and try again.');
        if (!response.ok || !response.headers.get('content-type')?.startsWith('audio/wav'))
          return failed();
        const bytes = await response.arrayBuffer();
        if (signal.aborted) return;
        audio = await context.decodeAudioData(bytes);
        if (signal.aborted) return;
        if (this.audio.size >= 12) this.audio.clear();
        this.audio.set(text, audio);
      }
      if (signal.aborted) return;
      if (context.state !== 'running') return failed();
      const source = context.createBufferSource();
      source.buffer = audio;
      source.connect(context.destination);
      source.onended = () => {
        if (!signal.aborted) this.stop(true);
      };
      source.start();
      this.source = source;
      clearTimeout(this.timer);
      this.timer = setTimeout(failed, audio.duration * 1000 + 5000);
      return source;
    } catch {
      failed();
    }
  }
}
