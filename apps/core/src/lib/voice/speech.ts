// A vowel repeats roughly every 2.5 to 13 ms. Test for a few cycles with a
// similar shape, so a click or a burst of air alone doesn't count as speech.
function voiced(frame: Float32Array) {
  for (let lag = 40; lag <= 208; lag += 2) {
    let cross = 0;
    let power = 0;
    for (let i = lag + 1; i < frame.length; i += 2) {
      const a = frame[i] - 0.55 * frame[i - 1];
      const b = frame[i - lag] - 0.55 * frame[i - lag - 1];
      cross += a * b;
      power += a * a + b * b;
    }
    if (cross * 2 > 0.5 * power) return true;
  }
  return false;
}

// 16 kHz mono. Listen for a cluster of voiced 20 ms frames above the room noise.
// This chooses whether to transcribe the entire clip, never where to cut it.
export function hasSpeech(samples: Float32Array, minimumFrames = 5) {
  const size = 320;
  const count = Math.floor(samples.length / size);
  if (count < minimumFrames) return false;
  const levels = new Float32Array(count);
  const background = new Float32Array(count);
  for (let f = 0; f < count; f++) {
    let energy = 0;
    let low = 0;
    let high = 0;
    // The chime's two notes repeat after about 31 and 20 samples.
    for (let i = f * size + 31; i < (f + 1) * size; i++) {
      energy += samples[i] ** 2;
      low += (samples[i] - samples[i - 31]) ** 2;
      high += (samples[i] - samples[i - 20]) ** 2;
    }
    background[f] = energy;
    levels[f] = Math.min(low, high) < 0.08 * energy ? 0 : Math.min(energy, low, high);
  }
  // The first buffers can be digital silence while the device opens. Estimate
  // the room level from the quieter frames that follow, even if speech starts immediately.
  const start = background.findIndex((energy) => energy > 1e-8);
  if (start < 0) return false;
  const sorted = background.subarray(start).sort();
  const floor = sorted[Math.floor(sorted.length * 0.15)];
  // Require twice the background amplitude and at least 100 ms of voiced
  // sound, allowing brief gaps between syllables.
  const threshold = Math.max(0.0001, floor * 4);
  const active: number[] = [];
  for (let f = 0; f < count; f++) {
    if (levels[f] < threshold || !voiced(samples.subarray(f * size, (f + 1) * size))) continue;
    while (active.length && f - active[0] >= minimumFrames + 3) active.shift();
    active.push(f);
    if (active.length === minimumFrames) return true;
  }
  return false;
}
