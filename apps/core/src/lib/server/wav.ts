// A short lead-in for spoken WAV clips. Speech that starts on its first sample loses its first
// syllable while the Mac's audio output wakes, so each clip gets a beat of silence and a soft start.

/** How much silence goes before the first word. */
export const LEAD_IN_MS = 150;
/** How long the first sound takes to reach full volume, so it starts without a click. */
const FADE_MS = 12;

interface Format {
  format: number;
  channels: number;
  rate: number;
  bits: number;
  blockAlign: number;
}

/**
 * The clip with `ms` of silence before it and a soft first sound. Anything that is not a PCM or
 * float WAV this can read comes back unchanged.
 */
export function withLeadIn(wav: Buffer, ms = LEAD_IN_MS): Buffer {
  if (wav.length < 12 || wav.toString('ascii', 0, 4) !== 'RIFF') return wav;
  if (wav.toString('ascii', 8, 12) !== 'WAVE') return wav;
  let fmt: Format | null = null;
  let at = 12;
  while (at + 8 <= wav.length) {
    const id = wav.toString('ascii', at, at + 4);
    const size = wav.readUInt32LE(at + 4);
    const body = at + 8;
    if (id === 'fmt ' && body + 16 <= wav.length) {
      fmt = {
        format: wav.readUInt16LE(body),
        channels: wav.readUInt16LE(body + 2),
        rate: wav.readUInt32LE(body + 4),
        blockAlign: wav.readUInt16LE(body + 12),
        bits: wav.readUInt16LE(body + 14)
      };
    }
    if (id === 'data') {
      if (!fmt || !fmt.blockAlign || !fmt.rate) return wav;
      // A file written while streaming may not know its size: the data then runs to the end.
      const end =
        size === 0 || size === 0xffffffff ? wav.length : Math.min(body + size, wav.length);
      const sound = Buffer.from(wav.subarray(body, end));
      fadeIn(sound, fmt);
      const pad = Buffer.alloc(Math.round((fmt.rate * ms) / 1000) * fmt.blockAlign);
      const head = Buffer.from(wav.subarray(0, body));
      head.writeUInt32LE(pad.length + sound.length, at + 4);
      const out = Buffer.concat([head, pad, sound, wav.subarray(end)]);
      out.writeUInt32LE(out.length - 8, 4);
      return out;
    }
    at = body + size + (size % 2);
  }
  return wav;
}

/** Ramps the first few milliseconds up from silence, in place. Only 16-bit PCM and 32-bit float. */
function fadeIn(sound: Buffer, f: Format): void {
  const frames = Math.min(
    Math.round((f.rate * FADE_MS) / 1000),
    Math.floor(sound.length / f.blockAlign)
  );
  const bytes = f.bits / 8;
  for (let i = 0; i < frames; i++) {
    const gain = i / frames;
    for (let c = 0; c < f.channels; c++) {
      const o = i * f.blockAlign + c * bytes;
      if (f.format === 1 && f.bits === 16)
        sound.writeInt16LE(Math.round(sound.readInt16LE(o) * gain), o);
      else if (f.format === 3 && f.bits === 32) sound.writeFloatLE(sound.readFloatLE(o) * gain, o);
    }
  }
}
