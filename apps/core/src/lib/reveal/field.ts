/**
 * The reveal's own particles: one canvas over the stage that speaks the mark's
 * language (fine glowing dots in the four bands) for the moments the mark
 * cannot draw itself. Dots leave the mark and settle into the shape of a
 * number, stream to a receipt as it arrives, burst where two sources meet,
 * tumble as a pile of things, or fly home into the mark to be kept.
 *
 * Plain canvas and typed arrays, no framework: the player owns the one
 * animation loop and calls `frame` from it, and stops calling when `frame`
 * says nothing is left alive. Positions come in as client rectangles, measured
 * by the caller once per effect, never per frame.
 */

export interface Field {
  /** Draws one frame, `dt` milliseconds after the last. True while anything is still alive. */
  frame(dt: number): boolean;
  /** Dots leave `from` (the mark) and settle into the text of `el`, which they then hand over to. */
  resolveText(el: HTMLElement, from: DOMRect, delay?: number): void;
  /** A short stream of dots from `from` to the middle of `to`. */
  stream(from: DOMRect, to: DOMRect, count?: number, delay?: number): void;
  /** A small burst and a ring at the middle of `at`, `delay` milliseconds from now. */
  burst(at: DOMRect, count?: number, delay?: number): void;
  /** `count` little pieces spill out of `from`, fall, and pile along the bottom edge. */
  tumble(from: DOMRect, count: number, delay?: number): void;
  /** `count` bright dots leave `from` and are taken into `into` (the mark). */
  absorb(from: DOMRect, into: DOMRect, count: number): void;
  /** Fade out whatever is on screen: the beat is over. */
  release(): void;
  clear(): void;
  destroy(): void;
}

/** How long the dots take to become a number, so the page knows when to show the real text. */
export const RESOLVE_MS = 1250;

const MAX = 7000;
const MAX_PIECES = 420;
const TAU = Math.PI * 2;

const easeInOut = (p: number) => (p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2);
const easeOut = (p: number) => 1 - Math.pow(1 - p, 3);

function rgb(color: string): [number, number, number] {
  const hex = color.trim().replace('#', '');
  if (!/^[0-9a-f]{6}$/i.test(hex)) return [247, 249, 253];
  return [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
}

/** A soft dot: a hot core that falls off into a glow of its band. Drawn once, stamped thousands of times. */
function sprite(color: [number, number, number]): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = c.height = 32;
  const g = c.getContext('2d');
  if (!g) return c;
  const [r, gr, b] = color;
  const grad = g.createRadialGradient(16, 16, 0, 16, 16, 16);
  grad.addColorStop(0, `rgba(255,255,255,1)`);
  grad.addColorStop(0.16, `rgba(${r},${gr},${b},1)`);
  grad.addColorStop(0.42, `rgba(${r},${gr},${b},0.32)`);
  grad.addColorStop(1, `rgba(${r},${gr},${b},0)`);
  g.fillStyle = grad;
  g.fillRect(0, 0, 32, 32);
  return c;
}

/**
 * `still` is reduced motion: every effect becomes a no-op, so the page's own
 * fades carry the beat and the canvas stays empty.
 */
export function createField(
  canvas: HTMLCanvasElement,
  still: boolean,
  /** Called when an effect begins, so a loop that has gone to sleep can be started again. */
  onbegin?: () => void
): Field {
  const ctx = canvas.getContext('2d');
  const style = getComputedStyle(document.documentElement);
  // The four bands and the ink, read from the tokens so the canvas can never drift from the page.
  const colors = () => [
    rgb(style.getPropertyValue('--color-band-1')),
    rgb(style.getPropertyValue('--color-band-2')),
    rgb(style.getPropertyValue('--color-band-3')),
    rgb(style.getPropertyValue('--color-band-4')),
    rgb(style.getPropertyValue('--color-content-primary'))
  ];
  let palette = colors();
  let sprites = palette.map(sprite);
  function recolor() {
    palette = colors();
    sprites = palette.map(sprite);
    onbegin?.();
  }
  window.addEventListener('uuli-appearance', recolor);
  const INK = 4;

  // One dot per index. A dot flies a curve from s through c to t, lingers at t, then fades.
  const sx = new Float32Array(MAX);
  const sy = new Float32Array(MAX);
  const cx = new Float32Array(MAX);
  const cy = new Float32Array(MAX);
  const tx = new Float32Array(MAX);
  const ty = new Float32Array(MAX);
  const age = new Float32Array(MAX);
  const delay = new Float32Array(MAX);
  const dur = new Float32Array(MAX);
  const hold = new Float32Array(MAX);
  const fade = new Float32Array(MAX);
  const size = new Float32Array(MAX);
  const seed = new Float32Array(MAX);
  const col = new Uint8Array(MAX);
  /** 0 flies in and lingers; 1 flies out and fades as it goes. */
  const mode = new Uint8Array(MAX);
  const alive = new Uint8Array(MAX);
  let count = 0;
  let cursor = 0;

  interface Ring {
    x: number;
    y: number;
    r0: number;
    r1: number;
    age: number;
    dur: number;
    col: number;
    width: number;
  }
  let rings: Ring[] = [];

  interface Piece {
    x: number;
    y: number;
    vx: number;
    vy: number;
    rot: number;
    vr: number;
    w: number;
    h: number;
    col: number;
    floor: number;
    delay: number;
    rest: boolean;
  }
  let pieces: Piece[] = [];

  let dpr = 1;
  let W = 0;
  let H = 0;
  let clock = 0;
  /** Counts down from 1 after `release`; everything is drawn through it, then cleared. */
  let releasing = 0;
  let dirty = false;

  const size_ = () => {
    const rect = canvas.getBoundingClientRect();
    const next = Math.min(window.devicePixelRatio || 1, 2);
    if (rect.width !== W || rect.height !== H || next !== dpr) {
      W = rect.width;
      H = rect.height;
      dpr = next;
      canvas.width = Math.round(W * dpr);
      canvas.height = Math.round(H * dpr);
    }
    return rect;
  };
  const watch = new ResizeObserver(() => size_());
  watch.observe(canvas);
  size_();

  const take = (): number => {
    // The pool is a ring: when it is full the oldest dot gives up its place.
    for (let n = 0; n < MAX; n++) {
      const i = (cursor + n) % MAX;
      if (!alive[i]) {
        cursor = (i + 1) % MAX;
        alive[i] = 1;
        count++;
        return i;
      }
    }
    const i = cursor;
    cursor = (cursor + 1) % MAX;
    return i;
  };

  const begin = () => {
    // A new effect while the last beat is still fading out: drop the old dots at once.
    if (releasing > 0) wipe();
    onbegin?.();
  };

  const wipe = () => {
    alive.fill(0);
    count = 0;
    rings = [];
    pieces = [];
    releasing = 0;
  };

  /** A point inside a circle, even by area, so the dots leave the whole mark and not its middle. */
  const inDisc = (rect: DOMRect, origin: DOMRect, spread = 0.46): [number, number] => {
    const a = Math.random() * TAU;
    const r = Math.sqrt(Math.random()) * Math.min(rect.width, rect.height) * spread;
    return [
      rect.left - origin.left + rect.width / 2 + Math.cos(a) * r,
      rect.top - origin.top + rect.height / 2 + Math.sin(a) * r
    ];
  };

  /**
   * A point on the mark's rim, on the half that faces `toward`, so dots leaving for the page
   * come off the edge of the mark rather than from inside its bounds.
   */
  const onRim = (rect: DOMRect, origin: DOMRect, toward: [number, number]): [number, number] => {
    const x = rect.left - origin.left + rect.width / 2;
    const y = rect.top - origin.top + rect.height / 2;
    const r = Math.min(rect.width, rect.height) / 2;
    const facing = Math.atan2(toward[1] - y, toward[0] - x);
    const a = facing + (Math.random() - 0.5) * Math.PI * 1.1;
    const d = r * (0.96 + Math.random() * 0.08);
    return [x + Math.cos(a) * d, y + Math.sin(a) * d];
  };

  const fly = (
    i: number,
    from: [number, number],
    to: [number, number],
    bend: number,
    opts: { delay: number; dur: number; hold: number; fade: number; size: number; col: number }
  ) => {
    sx[i] = from[0];
    sy[i] = from[1];
    tx[i] = to[0];
    ty[i] = to[1];
    // The curve's middle is pushed sideways, so a stream swirls instead of drawing straight lines.
    const dx = to[0] - from[0];
    const dy = to[1] - from[1];
    cx[i] = (from[0] + to[0]) / 2 - dy * bend;
    cy[i] = (from[1] + to[1]) / 2 + dx * bend;
    age[i] = 0;
    delay[i] = opts.delay;
    dur[i] = opts.dur;
    hold[i] = opts.hold;
    fade[i] = opts.fade;
    size[i] = opts.size;
    col[i] = opts.col;
    seed[i] = Math.random() * 1000;
    mode[i] = 0;
  };

  /** Where the ink of an element's text is, as points in canvas space. */
  const textPoints = (el: HTMLElement, origin: DOMRect): [number, number, number][] => {
    const rect = el.getBoundingClientRect();
    const text = el.textContent?.trim() ?? '';
    if (!text || rect.width < 2 || rect.height < 2) return [];
    const cs = getComputedStyle(el);
    const off = document.createElement('canvas');
    off.width = Math.ceil(rect.width);
    off.height = Math.ceil(rect.height);
    const g = off.getContext('2d', { willReadFrequently: true });
    if (!g) return [];
    g.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
    g.textBaseline = 'alphabetic';
    g.fillStyle = '#fff';
    const spacing = parseFloat(cs.letterSpacing) || 0;
    const m = g.measureText(text);
    const ascent = m.fontBoundingBoxAscent || parseFloat(cs.fontSize) * 0.8;
    const descent = m.fontBoundingBoxDescent || parseFloat(cs.fontSize) * 0.2;
    const baseline = (rect.height - (ascent + descent)) / 2 + ascent;
    // Letter by letter, because not every webview's canvas knows `letterSpacing`.
    let x = 0;
    for (const ch of text) {
      g.fillText(ch, x, baseline);
      x += g.measureText(ch).width + spacing;
    }
    const data = g.getImageData(0, 0, off.width, off.height).data;
    const points: [number, number, number][] = [];
    const step = 2;
    for (let py = 0; py < off.height; py += step) {
      for (let px = 0; px < off.width; px += step) {
        if (data[(py * off.width + px) * 4 + 3] > 120) {
          points.push([
            rect.left - origin.left + px + Math.random() * step,
            rect.top - origin.top + py + Math.random() * step,
            px / off.width
          ]);
        }
      }
    }
    return points;
  };

  return {
    resolveText(el, from, wait = 0) {
      if (still || !ctx) return;
      begin();
      const origin = size_();
      const points = textPoints(el, origin);
      if (points.length === 0) return;
      // Enough dots to read as type, never so many that two numbers starve each other.
      const want = Math.min(2200, Math.max(500, Math.round(points.length * 0.8)));
      for (let n = 0; n < want; n++) {
        const p = points[Math.floor(Math.random() * points.length)];
        const i = take();
        // Left to right, so the number is written rather than switched on.
        const sweep = p[2] * 260;
        fly(i, onRim(from, origin, [p[0], p[1]]), [p[0], p[1]], (Math.random() - 0.5) * 0.9, {
          delay: wait + sweep + Math.random() * 300,
          dur: 520 + Math.random() * 260,
          hold: 260 + Math.random() * 160,
          fade: 520,
          size: 1.9 + Math.random() * 1.5,
          // The band follows the position, matching the gradient the real text carries.
          col: Math.min(3, Math.floor(p[2] * 4 + (Math.random() - 0.5) * 0.9 + 0.001) | 0)
        });
        if (col[i] > 3) col[i] = 3;
      }
      dirty = true;
    },

    stream(from, to, n = 70, wait = 0) {
      if (still || !ctx) return;
      begin();
      const origin = size_();
      const target: [number, number] = [
        to.left - origin.left + to.width / 2,
        to.top - origin.top + to.height / 2
      ];
      const side = Math.random() < 0.5 ? -1 : 1;
      for (let k = 0; k < n; k++) {
        const i = take();
        const jitter = Math.min(to.width, to.height) * 0.3;
        fly(
          i,
          onRim(from, origin, target),
          [target[0] + (Math.random() - 0.5) * jitter, target[1] + (Math.random() - 0.5) * jitter],
          side * (0.12 + Math.random() * 0.22),
          {
            delay: wait + Math.random() * 380,
            dur: 480 + Math.random() * 240,
            hold: 0,
            fade: 260,
            size: 2.2 + Math.random() * 2,
            col: Math.floor(Math.random() * 4)
          }
        );
      }
      dirty = true;
    },

    burst(at, n = 46, wait = 0) {
      if (still || !ctx) return;
      begin();
      const origin = size_();
      const x = at.left - origin.left + at.width / 2;
      const y = at.top - origin.top + at.height / 2;
      for (let k = 0; k < n; k++) {
        const i = take();
        const a = Math.random() * TAU;
        const d = 26 + Math.random() * 64;
        fly(i, [x, y], [x + Math.cos(a) * d, y + Math.sin(a) * d], 0, {
          delay: wait,
          dur: 620 + Math.random() * 380,
          hold: 0,
          fade: 0,
          size: 1.8 + Math.random() * 1.8,
          col: Math.floor(Math.random() * 4)
        });
        mode[i] = 1;
      }
      rings.push({
        x,
        y,
        r0: at.width * 0.5,
        r1: at.width * 1.9,
        age: -wait,
        dur: 760,
        col: 2,
        width: 1.5
      });
      dirty = true;
    },

    tumble(from, n, wait = 0) {
      if (still || !ctx) return;
      begin();
      const origin = size_();
      const total = Math.min(MAX_PIECES, Math.max(12, Math.round(n)));
      // The pile is counted in columns, so pieces land on each other instead of through.
      const colW = 9;
      const heights = new Float32Array(Math.ceil(W / colW) + 1);
      const mid = from.left - origin.left + from.width / 2;
      for (let k = 0; k < total; k++) {
        const w = 5 + Math.random() * 6;
        const h = 5 + Math.random() * 7;
        // Where it will come to rest: spread wide, thickest under the number.
        const u = (Math.random() + Math.random() + Math.random()) / 3 - 0.5;
        const restX = Math.max(8, Math.min(W - 8, mid + u * W * 1.5));
        const c = Math.floor(restX / colW);
        const floor = H - 4 - heights[c] - h / 2;
        heights[c] += h * 0.8;
        const startX = from.left - origin.left + Math.random() * from.width;
        const startY = from.top - origin.top + from.height * (0.25 + Math.random() * 0.6);
        const fall = Math.max(40, floor - startY);
        const time = Math.sqrt((2 * fall) / 2100) + 0.25;
        pieces.push({
          x: startX,
          y: startY,
          vx: (restX - startX) / time,
          vy: -(260 + Math.random() * 380),
          rot: Math.random() * TAU,
          vr: (Math.random() - 0.5) * 14,
          w,
          h,
          col: Math.floor(Math.random() * 4),
          floor,
          delay: wait + Math.random() * 520,
          rest: false
        });
      }
      dirty = true;
    },

    absorb(from, into, n) {
      if (still || !ctx) return;
      begin();
      const origin = size_();
      const total = Math.min(40, Math.max(1, n));
      for (let k = 0; k < total; k++) {
        const start: [number, number] = [
          from.left - origin.left + from.width * (0.2 + Math.random() * 0.6),
          from.top - origin.top + from.height * (0.2 + Math.random() * 0.6)
        ];
        // Each kept thing is one bright dot with a short tail of fainter ones behind it.
        for (let tail = 0; tail < 7; tail++) {
          const i = take();
          fly(i, start, inDisc(into, origin, 0.12), 0.28, {
            delay: k * 150 + tail * 26,
            dur: 900,
            hold: 0,
            fade: 220,
            size: tail === 0 ? 6 : 3.4 - tail * 0.3,
            col: tail === 0 ? INK : 2 + (k % 2)
          });
        }
      }
      dirty = true;
    },

    release() {
      if (count > 0 || rings.length > 0 || pieces.length > 0) releasing = 1;
    },

    clear() {
      wipe();
      dirty = true;
    },

    frame(dt) {
      if (!ctx) return false;
      const nothing = count === 0 && rings.length === 0 && pieces.length === 0;
      if (nothing && !dirty) return false;
      dirty = false;
      clock += dt;
      if (releasing > 0) {
        releasing -= dt / 380;
        if (releasing <= 0) wipe();
      }
      const veil = releasing > 0 ? releasing : 1;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);
      if (count === 0 && rings.length === 0 && pieces.length === 0) return false;

      // Dots add their light where they overlap, as the mark's do.
      ctx.globalCompositeOperation = 'lighter';
      for (let i = 0; i < MAX; i++) {
        if (!alive[i]) continue;
        age[i] += dt;
        const t = age[i] - delay[i];
        if (t < 0) continue;
        let x: number;
        let y: number;
        let a: number;
        if (t < dur[i]) {
          const p = t / dur[i];
          const e = mode[i] === 1 ? easeOut(p) : easeInOut(p);
          const q = 1 - e;
          x = q * q * sx[i] + 2 * q * e * cx[i] + e * e * tx[i];
          y = q * q * sy[i] + 2 * q * e * cy[i] + e * e * ty[i];
          a = mode[i] === 1 ? 1 - p : Math.min(1, p * 5);
        } else {
          const after = t - dur[i];
          if (after > hold[i] + fade[i]) {
            alive[i] = 0;
            count--;
            continue;
          }
          // Settled dots shimmer in place: a number made of light, not a printed one.
          x = tx[i] + Math.sin(clock * 0.004 + seed[i]) * 0.7;
          y = ty[i] + Math.cos(clock * 0.0036 + seed[i] * 1.7) * 0.7;
          a = after < hold[i] ? 1 : 1 - (after - hold[i]) / (fade[i] || 1);
        }
        const s = size[i];
        ctx.globalAlpha = a * veil;
        ctx.drawImage(sprites[col[i]], x - s, y - s, s * 2, s * 2);
      }

      for (let r = rings.length - 1; r >= 0; r--) {
        const ring = rings[r];
        ring.age += dt;
        if (ring.age < 0) continue;
        const p = ring.age / ring.dur;
        if (p >= 1) {
          rings.splice(r, 1);
          continue;
        }
        const [cr, cg, cb] = palette[ring.col];
        ctx.globalAlpha = (1 - p) * 0.5 * veil;
        ctx.strokeStyle = `rgb(${cr},${cg},${cb})`;
        const radius = ring.r0 + (ring.r1 - ring.r0) * easeOut(p);
        ctx.beginPath();
        ctx.arc(ring.x, ring.y, radius, 0, TAU);
        // A wide faint stroke under a fine one: a ring of light, not a drawn circle.
        ctx.lineWidth = ring.width * 7;
        ctx.globalAlpha = (1 - p) * 0.12 * veil;
        ctx.stroke();
        ctx.lineWidth = ring.width;
        ctx.globalAlpha = (1 - p) * 0.5 * veil;
        ctx.stroke();
      }

      ctx.globalCompositeOperation = 'source-over';
      const s = dt / 1000;
      for (const piece of pieces) {
        if (piece.delay > 0) {
          piece.delay -= dt;
          continue;
        }
        if (!piece.rest) {
          piece.vy += 2100 * s;
          piece.x += piece.vx * s;
          piece.y += piece.vy * s;
          piece.rot += piece.vr * s;
          if (piece.y >= piece.floor && piece.vy > 0) {
            piece.y = piece.floor;
            // One small bounce, then it lies where it fell.
            if (piece.vy > 420) {
              piece.vy = -piece.vy * 0.24;
              piece.vx *= 0.3;
              piece.vr *= 0.4;
            } else piece.rest = true;
          }
        }
        const [cr, cg, cb] = palette[piece.col];
        ctx.setTransform(dpr, 0, 0, dpr, piece.x * dpr, piece.y * dpr);
        ctx.rotate(piece.rot);
        ctx.globalAlpha = 0.82 * veil;
        ctx.fillStyle = `rgb(${cr},${cg},${cb})`;
        ctx.beginPath();
        ctx.roundRect(-piece.w / 2, -piece.h / 2, piece.w, piece.h, 1.6);
        ctx.fill();
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.globalAlpha = 1;

      const moving = count > 0 || rings.length > 0 || releasing > 0;
      // A pile at rest needs no more frames: the last one drawn stays on the canvas.
      return moving || pieces.some((p) => !p.rest || p.delay > 0);
    },

    destroy() {
      window.removeEventListener('uuli-appearance', recolor);
      watch.disconnect();
      wipe();
    }
  };
}
