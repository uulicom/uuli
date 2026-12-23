import type { Scene } from './layout.ts';
import { KIND_BUCKET, KIND_ENTITY, KIND_ITEM, KIND_OBSERVATION, KIND_TOPIC } from './types.ts';

/**
 * Draws the map on one canvas, in the reveal's language: fine dots that add
 * their light where they overlap, lines of light between things that agree,
 * and the four brand bands as the only colour.
 *
 * The component owns the one animation loop and calls `frame` from it. `frame`
 * answers whether anything is still moving, and the loop stops when nothing
 * is: a map nobody is touching draws no frames at all.
 */

export interface Camera {
  /** The world point at the middle of the view. */
  x: number;
  y: number;
  /** Pixels per world unit. */
  z: number;
}

export interface MapRenderer {
  readonly camera: Camera;
  readonly width: number;
  readonly height: number;
  /** A new memory to draw. `play` runs the entrance; without it the map is simply there. */
  setScene(scene: Scene, play: boolean): void;
  /** The focused node, with what is lit around it. -1 clears. `quiet` sends no light along the links. */
  setFocus(node: number, nodes: Uint8Array | null, links: Uint8Array | null, quiet?: boolean): void;
  setHover(node: number): void;
  /** Where the keyboard is. */
  setCursor(node: number): void;
  /** A set a search wants lit. */
  setHighlight(nodes: Uint8Array | null): void;
  /** The zoom at which the whole map fits: item names wait for more zoom than this. */
  setFitZoom(z: number): void;
  /** Ask for one more frame (the camera moved). */
  invalidate(): void;
  recolor(): void;
  /** Draws one frame. True while anything is still moving. */
  frame(dt: number): boolean;
  /** The node under a point of the canvas, or -1. */
  hit(px: number, py: number): number;
  /** Re-read the canvas's size. True when it changed. */
  resize(): boolean;
  destroy(): void;
}

type RGB = [number, number, number];

interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

interface Heading {
  x: number;
  y: number;
  width: number;
}

/** At Fit, shrinking the map leaves text at reading size. Spread nearby
 * headings together so the first drawn never takes a neighbour's place.
 * Map areas are few (up to twelve). Keep each near its original disc. */
export function spaceHeadings(labels: Heading[], width: number) {
  const row = labels
    .map((label) => {
      const half = label.width / 2 + 4;
      const room = Math.min(42, half + 8);
      return {
        label,
        half,
        left: Math.max(half, label.x - room),
        right: Math.min(width - half, label.x + room)
      };
    })
    .sort((a, b) => a.label.x - b.label.x);
  for (const item of row) item.label.x = Math.max(item.left, Math.min(item.right, item.label.x));
  for (let pass = 0; pass < 8; pass++) {
    let shifted = false;
    for (let i = 0; i < row.length; i++) {
      const a = row[i];
      for (let j = i + 1; j < row.length; j++) {
        const b = row[j];
        if (Math.abs(a.label.y - b.label.y) >= 16) continue;
        const need = a.label.x + a.half + b.half + 1 - b.label.x;
        if (need < 0.5) continue;
        const left = Math.min(need, Math.max(0, a.label.x - a.left));
        const right = Math.min(need, Math.max(0, b.right - b.label.x));
        a.label.x -= Math.min(left, Math.max(need / 2, need - right));
        b.label.x += Math.min(right, Math.max(need / 2, need - left));
        if (left || right) shifted = true;
      }
    }
    if (!shifted) break;
  }
}

const TAU = Math.PI * 2;
const BLOOM_MS = 950;
const DIM = 0.11;

const easeOut = (p: number) => 1 - Math.pow(1 - p, 3);
const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

function rgb(color: string): RGB {
  const hex = color.trim().replace('#', '');
  if (!/^[0-9a-f]{6}$/i.test(hex)) return [247, 249, 253];
  return [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16)) as RGB;
}

const mix = (a: RGB, b: RGB, t: number): RGB => [
  Math.round(a[0] + (b[0] - a[0]) * t),
  Math.round(a[1] + (b[1] - a[1]) * t),
  Math.round(a[2] + (b[2] - a[2]) * t)
];

const css = (c: RGB, a: number) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;

/** The reveal's soft dot: a hot core that falls off into a glow of its colour. */
function dot(color: RGB, core: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d');
  if (!g) return c;
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(core, css(color, 1));
  grad.addColorStop(Math.min(0.9, core + 0.26), css(color, 0.3));
  grad.addColorStop(1, css(color, 0));
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  return c;
}

/** An observation's mark: a four-point spark, so a conclusion never reads as one more dot. */
function spark(ink: RGB, glow: RGB): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = c.height = 96;
  const g = c.getContext('2d');
  if (!g) return c;
  const halo = g.createRadialGradient(48, 48, 0, 48, 48, 48);
  halo.addColorStop(0, css(glow, 0.55));
  halo.addColorStop(0.45, css(glow, 0.14));
  halo.addColorStop(1, css(glow, 0));
  g.fillStyle = halo;
  g.fillRect(0, 0, 96, 96);
  g.translate(48, 48);
  g.beginPath();
  const long = 30;
  const waist = 5.5;
  for (let k = 0; k < 4; k++) {
    const a = (k / 4) * TAU - Math.PI / 2;
    const b = a + TAU / 8;
    const x = Math.cos(a) * long;
    const y = Math.sin(a) * long;
    if (k === 0) g.moveTo(x, y);
    else g.lineTo(x, y);
    const nx = Math.cos(a + TAU / 4) * long;
    const ny = Math.sin(a + TAU / 4) * long;
    g.quadraticCurveTo(Math.cos(b) * waist, Math.sin(b) * waist, nx, ny);
  }
  g.closePath();
  g.fillStyle = css(ink, 1);
  g.shadowColor = css(glow, 1);
  g.shadowBlur = 10;
  g.fill();
  return c;
}

/**
 * A topic's mark: a small gathering of points inside a fine ring. Many pages
 * and searches that turned out to be one thing, so it is drawn as many drawn
 * together, and never reads as a single dot or as a conclusion.
 */
function cluster(color: RGB, ink: RGB): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  if (!g) return c;
  const halo = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  halo.addColorStop(0, css(color, 0.62));
  halo.addColorStop(0.42, css(color, 0.26));
  halo.addColorStop(1, css(color, 0));
  g.fillStyle = halo;
  g.fillRect(0, 0, 128, 128);
  g.beginPath();
  g.arc(64, 64, 38, 0, TAU);
  g.strokeStyle = css(mix(color, ink, 0.4), 0.95);
  g.lineWidth = 2.4;
  g.stroke();
  // Seven points wound out from the middle, the way a bucket's own items are.
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let n = 0; n < 7; n++) {
    const d = n === 0 ? 0 : 9.8 * Math.sqrt(n + 0.6);
    const a = n * golden - 0.6;
    const x = 64 + Math.cos(a) * d;
    const y = 64 + Math.sin(a) * d;
    const size = n === 0 ? 11 : 8 - n * 0.3;
    const point = g.createRadialGradient(x, y, 0, x, y, size);
    point.addColorStop(0, css(ink, 1));
    point.addColorStop(0.45, css(mix(color, ink, 0.5), 0.95));
    point.addColorStop(1, css(color, 0));
    g.fillStyle = point;
    g.fillRect(x - size, y - size, size * 2, size * 2);
  }
  return c;
}

/** The glow a bucket's disc sits in. */
function haze(color: RGB): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  if (!g) return c;
  const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grad.addColorStop(0, css(color, 0.2));
  grad.addColorStop(0.55, css(color, 0.085));
  grad.addColorStop(1, css(color, 0));
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  return c;
}

/**
 * `still` is reduced motion: no entrance, no fades, no travelling light. The
 * map is drawn as it is, and redrawn only when something changes.
 */
export function createRenderer(canvas: HTMLCanvasElement, still: boolean): MapRenderer {
  const ctx = canvas.getContext('2d');
  const style = getComputedStyle(document.documentElement);
  const token = (name: string) => rgb(style.getPropertyValue(name));
  // Read from the tokens, so the canvas can never drift from the page.
  const readBands = () => [1, 2, 3, 4].map((i) => token(`--color-band-${i}`));
  let bands = readBands();
  let ink = token('--color-content-primary');
  let soft = token('--color-content-secondary');
  let muted = token('--color-content-muted');
  let ground = token('--color-surface-sunken');
  const family = style.getPropertyValue('--font-sans').trim() || 'system-ui, sans-serif';

  /** A colour from the sweep of the four bands, closing back on the first so the ring has no seam. */
  const sweep = (t: number): RGB => {
    const p = (((t % 1) + 1) % 1) * 4;
    const i = Math.floor(p) % 4;
    return mix(bands[i], bands[(i + 1) % 4], p - Math.floor(p));
  };

  const camera: Camera = { x: 0, y: 0, z: 1 };
  let scene: Scene | null = null;
  let dpr = 1;
  let W = 0;
  let H = 0;
  let fitZoom = 1;

  // Per region: its colour and the sprites cut from it.
  let colours: RGB[] = [];
  let dots: HTMLCanvasElement[] = [];
  let cores: HTMLCanvasElement[] = [];
  let hazes: HTMLCanvasElement[] = [];
  let clusters: HTMLCanvasElement[] = [];
  /** Per region: its colour brought most of the way to white, for the names of its topics. */
  let tints: RGB[] = [];
  let mark = spark(ink, bands[0]);
  let lightDot = dot(ink, 0.3);

  function paintSprites(next: Scene) {
    colours = next.regions.map((reg) => sweep(reg.hue));
    dots = colours.map((c) => dot(c, 0.2));
    // An entity is lighter at its heart than an item: it is where sources meet.
    cores = colours.map((c) => dot(mix(c, ink, 0.45), 0.34));
    hazes = colours.map((c) => haze(c));
    clusters = colours.map((c) => cluster(c, ink));
    tints = colours.map((c) => mix(c, ink, 0.62));
  }

  // Keep the camera, search matches and keyboard focus while the colours change.
  function recolor() {
    bands = readBands();
    ink = token('--color-content-primary');
    soft = token('--color-content-secondary');
    muted = token('--color-content-muted');
    ground = token('--color-surface-sunken');
    mark = spark(ink, bands[0]);
    lightDot = dot(ink, 0.3);
    if (scene) paintSprites(scene);
    dirty = true;
  }

  // Per node, this frame: where it is on screen, how big, how visible.
  let sx = new Float32Array(0);
  let sy = new Float32Array(0);
  let size = new Float32Array(0);
  let born = new Float32Array(0);
  /** 1 when lit, DIM when a focus elsewhere has put it in the dark. Eased, so focus fades in. */
  let vis = new Float32Array(0);
  let lab = new Float32Array(0);
  let labSide = new Int8Array(0);
  let labWidth = new Float32Array(0);
  let labText: string[] = [];
  /** A topic's name cut short, for when the whole of it finds no room. */
  let cutText: string[] = [];
  let cutWidth = new Float32Array(0);
  let cut = new Uint8Array(0);
  let labOrder: number[] = [];
  let regionVis = new Float32Array(0);
  let linkLit = new Float32Array(0);
  /** Per region: how far to turn its resting links down, so a bucket with hundreds does not glare. */
  let bundle = new Float32Array(0);

  let focus = -1;
  let hover = -1;
  let cursor = -1;
  let litNodes: Uint8Array | null = null;
  let litLinks: Uint8Array | null = null;
  let highlight: Uint8Array | null = null;
  let litCount = 0;

  /** A point of light that runs along a lit link once, when a focus lands. */
  interface Pulse {
    link: number;
    age: number;
    outward: boolean;
  }
  let pulses: Pulse[] = [];

  let clock = 0;
  let introDone = true;
  let dirty = true;

  const NAME = `600 12px ${family}`;
  const ITEM = `500 11px ${family}`;
  const LOUD = `700 13px ${family}`;
  const REGION = `700 10.5px ${family}`;
  const spaced = ctx !== null && 'letterSpacing' in ctx;

  const short = (text: string, max: number) =>
    text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;

  const resize = () => {
    const rect = canvas.getBoundingClientRect();
    const next = Math.min(window.devicePixelRatio || 1, 2);
    if (rect.width === W && rect.height === H && next === dpr) return false;
    W = rect.width;
    H = rect.height;
    dpr = next;
    canvas.width = Math.max(1, Math.round(W * dpr));
    canvas.height = Math.max(1, Math.round(H * dpr));
    dirty = true;
    return true;
  };
  resize();

  const measure = () => {
    if (!ctx || !scene) return;
    for (let i = 0; i < scene.nodes.length; i++) {
      const k = scene.kind[i];
      labText[i] = short(scene.nodes[i].label, k === KIND_OBSERVATION ? 44 : 30);
      ctx.font = k === KIND_ENTITY || k === KIND_TOPIC ? NAME : ITEM;
      labWidth[i] = ctx.measureText(labText[i]).width;
      if (k === KIND_TOPIC) {
        cutText[i] = short(scene.nodes[i].label, 17);
        cutWidth[i] = ctx.measureText(cutText[i]).width;
      }
    }
  };

  const setScene = (next: Scene, play: boolean) => {
    scene = next;
    const n = next.nodes.length;
    sx = new Float32Array(n);
    sy = new Float32Array(n);
    size = new Float32Array(n);
    born = new Float32Array(n);
    vis = new Float32Array(n).fill(1);
    lab = new Float32Array(n);
    labSide = new Int8Array(n);
    labWidth = new Float32Array(n);
    labText = new Array<string>(n).fill('');
    cutText = new Array<string>(n).fill('');
    cutWidth = new Float32Array(n);
    cut = new Uint8Array(n);
    regionVis = new Float32Array(next.regions.length).fill(1);
    linkLit = new Float32Array(next.links.length);
    bundle = new Float32Array(next.regions.length);
    for (const link of next.links) bundle[link.region]++;
    for (let at = 0; at < bundle.length; at++) {
      bundle[at] = Math.min(1, Math.max(0.4, Math.sqrt(30 / Math.max(1, bundle[at]))));
    }
    labOrder = Array.from({ length: n }, (_, i) => i)
      .filter((i) => next.kind[i] !== KIND_BUCKET && next.kind[i] !== KIND_OBSERVATION)
      .sort((a, b) => next.rank[b] - next.rank[a]);
    paintSprites(next);
    focus = hover = cursor = -1;
    litNodes = litLinks = null;
    pulses = [];
    clock = 0;
    introDone = still || !play;
    measure();
    // The typeface may land after the first frame: measure again with the real one.
    void document.fonts?.ready.then(() => {
      if (scene === next) {
        measure();
        dirty = true;
      }
    });
    dirty = true;
  };

  /** Where a node is right now, in world units: on its way out from its bucket, or home. */
  const place = (s: Scene) => {
    const half = { w: W / 2, h: H / 2 };
    const grow = Math.min(2.2, Math.max(0.62, Math.pow(camera.z, 0.55)));
    const n = s.nodes.length;
    if (introDone) {
      for (let i = 0; i < n; i++) {
        sx[i] = (s.x[i] - camera.x) * camera.z + half.w;
        sy[i] = (s.y[i] - camera.y) * camera.z + half.h;
        size[i] = s.r[i] * grow;
        born[i] = 1;
      }
      return;
    }
    for (let i = 0; i < n; i++) {
      const p = clamp01((clock - s.delay[i]) / BLOOM_MS);
      const e = easeOut(p);
      let wx = s.x[i];
      let wy = s.y[i];
      if (p < 1) {
        // Out from the heart of its bucket on a curl, as a seed head opens.
        const dx = s.x[i] - s.ox[i];
        const dy = s.y[i] - s.oy[i];
        const turn = s.kind[i] === KIND_ITEM ? (1 - e) * 1.1 : 0;
        const cos = Math.cos(turn);
        const sin = Math.sin(turn);
        wx = s.ox[i] + (dx * cos - dy * sin) * e;
        wy = s.oy[i] + (dx * sin + dy * cos) * e;
      }
      sx[i] = (wx - camera.x) * camera.z + half.w;
      sy[i] = (wy - camera.y) * camera.z + half.h;
      size[i] = s.r[i] * grow * (0.4 + 0.6 * e);
      born[i] = clamp01(p * 2.5);
    }
  };

  /** Moves one eased value toward its target. True while it still has some way to go. */
  const ease = (arr: Float32Array, i: number, target: number, step: number) => {
    const d = target - arr[i];
    if (d === 0) return false;
    if (still || Math.abs(d) < 0.012) {
      arr[i] = target;
      return false;
    }
    arr[i] += d * step;
    return true;
  };

  const boxes: Box[] = [];
  const free = (b: Box) => {
    if (b.x0 < 0 || b.x1 > W || b.y0 < 0 || b.y1 > H) return false;
    for (let k = 0; k < boxes.length; k++) {
      const o = boxes[k];
      if (b.x0 < o.x1 && b.x1 > o.x0 && b.y0 < o.y1 && b.y1 > o.y0) return false;
    }
    return true;
  };

  /** How far a node's drawn light reaches from its middle: a topic's ring is wider than a dot. */
  const body = (i: number) => size[i] * (scene && scene.kind[i] === KIND_TOPIC ? 0.66 : 0.42);

  /**
   * Where a node's name starts, for each place it can sit: 1 after the node, -1 before it,
   * 2 under it, -2 over it, and four corners. The middle of the line of text, since names are drawn on it.
   */
  const seat = (i: number, side: number, width: number): [number, number] => {
    const gap = body(i) + 5;
    if (side === 1) return [sx[i] + gap, sy[i] + 0.5];
    if (side === -1) return [sx[i] - gap - width, sy[i] + 0.5];
    if (Math.abs(side) === 2) {
      return [sx[i] - width / 2, sy[i] + (side > 0 ? 1 : -1) * (body(i) + 11)];
    }
    // The four corners, for a long name in a crowded place: 3 and 4 after the node (under,
    // over), -3 and -4 before it.
    const lift = (Math.abs(side) === 3 ? 1 : -1) * (body(i) * 0.9 + 8.5);
    const tuck = body(i) * 0.55 + 2;
    return [side > 0 ? sx[i] + tuck : sx[i] - tuck - width, sy[i] + lift];
  };

  /** The box a node's name would take there, with a little air around it. */
  const boxFor = (i: number, side: number, width: number, tall: number): Box => {
    const [x, y] = seat(i, side, width);
    return { x0: x - 3, y0: y - tall, x1: x + width + 3, y1: y + tall };
  };

  const text = (
    g: CanvasRenderingContext2D,
    value: string,
    x: number,
    y: number,
    colour: RGB,
    alpha: number
  ) => {
    // A dark edge under every name, so it reads over dots and lines alike.
    g.globalAlpha = alpha * 0.9;
    g.strokeStyle = css(ground, 1);
    g.lineWidth = 3.5;
    g.lineJoin = 'round';
    g.strokeText(value, x, y);
    g.globalAlpha = alpha;
    g.fillStyle = css(colour, 1);
    g.fillText(value, x, y);
  };

  const frame = (dt: number): boolean => {
    if (!ctx || !scene) return false;
    if (!dirty) return false;
    const s = scene;
    dirty = false;
    let moving = false;
    clock += dt;
    if (!introDone) {
      if (clock >= s.introMs) introDone = true;
      else moving = true;
    }
    const step = Math.min(1, dt / 130);
    const focused = focus >= 0 && litNodes !== null;
    const searching = !focused && highlight !== null;
    const n = s.nodes.length;

    place(s);

    for (let i = 0; i < n; i++) {
      const target = focused
        ? (litNodes as Uint8Array)[i]
          ? 1
          : DIM
        : searching
          ? (highlight as Uint8Array)[i]
            ? 1
            : 0.26
          : 1;
      if (ease(vis, i, target, step)) moving = true;
    }
    for (let at = 0; at < s.regions.length; at++) {
      const reg = s.regions[at];
      let target = 1;
      if (focused) {
        target = reg.node === focus ? 1 : 0.32;
        if (target < 1 && s.region[focus] === at) target = 0.7;
      }
      if (ease(regionVis, at, target, step)) moving = true;
    }
    for (let l = 0; l < s.links.length; l++) {
      const target = focused && litLinks && litLinks[l] ? 1 : 0;
      if (ease(linkLit, l, target, step)) moving = true;
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    const z = camera.z;
    const hw = W / 2;
    const hh = H / 2;

    // The buckets: a haze and a hairline ring each.
    ctx.globalCompositeOperation = 'lighter';
    for (let at = 0; at < s.regions.length; at++) {
      const reg = s.regions[at];
      const rise = introDone ? 1 : easeOut(clamp01((clock - at * 55) / 700));
      const x = (reg.x - camera.x) * z + hw;
      const y = (reg.y - camera.y) * z + hh;
      const radius = reg.radius * z;
      if (x + radius * 1.7 < 0 || x - radius * 1.7 > W) continue;
      const a = regionVis[at] * rise;
      const glow = radius * 1.65;
      ctx.globalAlpha = a;
      ctx.drawImage(hazes[at], x - glow, y - glow, glow * 2, glow * 2);
      const selected = reg.node >= 0 && (reg.node === focus || reg.node === cursor);
      ctx.beginPath();
      ctx.arc(x, y, (radius + 3 * Math.min(1.6, z)) * (0.86 + 0.14 * rise), 0, TAU);
      ctx.strokeStyle = css(colours[at], 1);
      ctx.lineWidth = selected ? 1.5 : 1;
      ctx.globalAlpha = a * (selected ? 0.9 : reg.node === hover ? 0.55 : 0.26);
      ctx.stroke();
    }

    // The links at rest: one faint stroke per bucket colour, so a bundle glows where it is thick.
    const quiet = focused ? 0.05 : searching ? 0.09 : 0.26;
    ctx.lineWidth = 0.8;
    for (let at = 0; at < s.regions.length; at++) {
      ctx.beginPath();
      let any = false;
      for (let l = 0; l < s.links.length; l++) {
        const link = s.links[l];
        if (link.region !== at) continue;
        const a = link.entity;
        const b = link.item;
        let grown = 1;
        if (!introDone) {
          grown = easeOut(clamp01((clock - Math.max(s.delay[a], s.delay[b]) - 520) / 760));
          if (grown <= 0) continue;
        }
        const cx = (link.cx - camera.x) * z + hw;
        const cy = (link.cy - camera.y) * z + hh;
        ctx.moveTo(sx[a], sy[a]);
        if (grown >= 1) ctx.quadraticCurveTo(cx, cy, sx[b], sy[b]);
        else {
          // The first part of the curve only: the link is drawn outward from the entity.
          const q = 1 - grown;
          const mx = sx[a] + (cx - sx[a]) * grown;
          const my = sy[a] + (cy - sy[a]) * grown;
          const ex = q * q * sx[a] + 2 * q * grown * cx + grown * grown * sx[b];
          const ey = q * q * sy[a] + 2 * q * grown * cy + grown * grown * sy[b];
          ctx.quadraticCurveTo(mx, my, ex, ey);
        }
        any = true;
      }
      if (!any) continue;
      ctx.strokeStyle = css(colours[at], 1);
      ctx.globalAlpha = quiet * bundle[at];
      ctx.stroke();
    }

    // The lit links: each one from white at the entity into its bucket's colour.
    if (focused || linkLit.some((v) => v > 0)) {
      for (let l = 0; l < s.links.length; l++) {
        const lit = linkLit[l];
        if (lit <= 0.01) continue;
        const link = s.links[l];
        const a = link.entity;
        const b = link.item;
        const cx = (link.cx - camera.x) * z + hw;
        const cy = (link.cy - camera.y) * z + hh;
        const grad = ctx.createLinearGradient(sx[a], sy[a], sx[b], sy[b]);
        grad.addColorStop(0, css(ink, 0.95));
        grad.addColorStop(0.5, css(colours[link.region], 0.9));
        grad.addColorStop(1, css(colours[link.region], 0.75));
        ctx.strokeStyle = grad;
        ctx.beginPath();
        ctx.moveTo(sx[a], sy[a]);
        ctx.quadraticCurveTo(cx, cy, sx[b], sy[b]);
        // A wide faint stroke under a fine one: a line of light, not a drawn line.
        ctx.lineWidth = 5;
        ctx.globalAlpha = lit * 0.1;
        ctx.stroke();
        ctx.lineWidth = 1.15;
        ctx.globalAlpha = lit * 0.82;
        ctx.stroke();
      }
    }

    // The nodes. Items first, so the brighter kinds sit over them.
    const layers = [KIND_ITEM, KIND_ENTITY, KIND_TOPIC, KIND_OBSERVATION];
    for (let pass = 0; pass < layers.length; pass++) {
      for (let i = 0; i < n; i++) {
        const k = s.kind[i];
        if (k !== layers[pass] || s.region[i] < 0) continue;
        const x = sx[i];
        const y = sy[i];
        const r = size[i];
        if (x + r < 0 || x - r > W || y + r < 0 || y - r > H) continue;
        const a = vis[i] * born[i];
        if (k === KIND_ITEM) {
          // A lit item is shown at full strength, however little it is used: it is the point now.
          const own = focused && (litNodes as Uint8Array)[i] ? 1 : 0.5 + 0.5 * s.strength[i];
          ctx.globalAlpha = a * own;
          ctx.drawImage(dots[s.region[i]], x - r, y - r, r * 2, r * 2);
        } else if (k === KIND_ENTITY) {
          ctx.globalAlpha = a;
          ctx.drawImage(cores[s.region[i]], x - r, y - r, r * 2, r * 2);
        } else if (k === KIND_TOPIC) {
          ctx.globalAlpha = a;
          ctx.drawImage(clusters[s.region[i]], x - r * 1.1, y - r * 1.1, r * 2.2, r * 2.2);
        } else {
          ctx.globalAlpha = a;
          ctx.drawImage(mark, x - r * 1.5, y - r * 1.5, r * 3, r * 3);
        }
      }
    }

    // Light running out along the lit links, once.
    if (pulses.length) {
      for (let p = pulses.length - 1; p >= 0; p--) {
        const pulse = pulses[p];
        pulse.age += dt;
        const t = pulse.age / 620;
        if (t >= 1) {
          pulses.splice(p, 1);
          continue;
        }
        if (t < 0) continue;
        const link = s.links[pulse.link];
        const e = pulse.outward ? easeOut(t) : 1 - easeOut(t);
        const q = 1 - e;
        const cx = (link.cx - camera.x) * z + hw;
        const cy = (link.cy - camera.y) * z + hh;
        const x = q * q * sx[link.entity] + 2 * q * e * cx + e * e * sx[link.item];
        const y = q * q * sy[link.entity] + 2 * q * e * cy + e * e * sy[link.item];
        ctx.globalAlpha = Math.sin(t * Math.PI);
        ctx.drawImage(lightDot, x - 5, y - 5, 10, 10);
      }
      if (pulses.length) moving = true;
    }

    // Rings: what a search lit, where the keyboard is, what is under the pointer, what is focused.
    ctx.globalCompositeOperation = 'source-over';
    const ring = (i: number, colour: RGB, alpha: number, width: number, pad: number) => {
      if (i < 0 || s.kind[i] === KIND_BUCKET) return;
      ctx.beginPath();
      ctx.arc(sx[i], sy[i], Math.max(6, body(i) + size[i] * 0.08 + pad), 0, TAU);
      ctx.strokeStyle = css(colour, 1);
      ctx.globalAlpha = alpha;
      ctx.lineWidth = width;
      ctx.stroke();
    };
    if (highlight) {
      for (let i = 0; i < n; i++) if (highlight[i]) ring(i, bands[0], 0.85 * born[i], 1.2, 4);
    }
    if (hover >= 0 && hover !== focus) ring(hover, ink, 0.55, 1, 4);
    if (focus >= 0) {
      ring(focus, bands[2], 0.35, 4, 6);
      ring(focus, ink, 0.95, 1.4, 6);
    }
    if (cursor >= 0 && cursor !== focus) {
      ring(cursor, ink, 0.9, 1.2, 5);
      ring(cursor, ink, 0.4, 1, 9);
    }

    // Names. Chosen fresh each frame, strongest first, and a name only lands where nothing is.
    boxes.length = 0;
    const want = new Uint8Array(n);
    const namesReady = introDone || clock > s.introMs - 650;
    // The bright things hold their own ground first: no name is ever written across a bridge
    // or a conclusion.
    for (let i = 0; i < n; i++) {
      const k = s.kind[i];
      if (k !== KIND_ENTITY && k !== KIND_OBSERVATION && k !== KIND_TOPIC) continue;
      if (sx[i] < -20 || sx[i] > W + 20 || sy[i] < -20 || sy[i] > H + 20) continue;
      const half =
        k === KIND_ENTITY ? size[i] * 0.3 + 1.5 : k === KIND_TOPIC ? size[i] * 0.55 : size[i] * 0.8;
      boxes.push({ x0: sx[i] - half, y0: sy[i] - half, x1: sx[i] + half, y1: sy[i] + half });
    }
    let named = 0;
    const claim = (i: number, forced: boolean) => {
      if (want[i] || s.kind[i] === KIND_BUCKET) return false;
      if (sx[i] < -40 || sx[i] > W + 40 || sy[i] < -10 || sy[i] > H + 10) return false;
      const width = labWidth[i] * (forced ? 1.14 : 1);
      // Keep the place it already has, so a name does not jump while the map moves.
      const first = labSide[i] || 1;
      if (forced) {
        const side = Math.abs(first) === 1 ? first : 1;
        labSide[i] = side;
        want[i] = 1;
        cut[i] = 0;
        boxes.push(boxFor(i, side, width, 10.5));
        return true;
      }
      // Beside it first. An entity may also carry its name under or over it; an item, packed
      // in among its neighbours, may not.
      const tries =
        s.kind[i] === KIND_ITEM
          ? [Math.abs(first) === 1 ? first : 1, Math.abs(first) === 1 ? -first : -1]
          : s.kind[i] === KIND_TOPIC
            ? [first, 1, -1, 2, -2, 3, 4, -3, -4]
            : [first, 1, -1, 2, -2];
      // A topic is always named: where the whole name finds no room, the start of it does.
      const lengths = s.kind[i] === KIND_TOPIC && cutWidth[i] < width - 12 ? 2 : 1;
      for (let pass = 0; pass < lengths; pass++) {
        const w = pass === 0 ? width : cutWidth[i];
        for (const side of tries) {
          const box = boxFor(i, side, w, 8.5);
          if (!free(box)) continue;
          labSide[i] = side;
          // Mid-fade, a name keeps the length it has: it never changes under the eye.
          if (lab[i] < 0.05 || cut[i] === pass) cut[i] = pass;
          else if (cut[i] === 0) continue;
          want[i] = 1;
          boxes.push(box);
          named++;
          return true;
        }
      }
      return false;
    };
    if (namesReady) {
      if (focus >= 0) claim(focus, true);
      if (cursor >= 0) claim(cursor, true);
      if (hover >= 0) claim(hover, true);
    }

    // Bucket names sit above or below the disc. When zoomed, omit partial words at the edges.
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'center';
    ctx.font = REGION;
    const fit = z <= fitZoom * 1.01;
    const headings = [];
    for (let at = 0; at < s.regions.length; at++) {
      const reg = s.regions[at];
      const x = (reg.x - camera.x) * z + hw;
      const edge = reg.radius * z + 15 + 3 * Math.min(1.6, z);
      const y = (reg.y - camera.y) * z + hh + (reg.labelBelow ? edge : -edge);
      if (x < -80 || x > W + 80 || y < -12 || y > H + 12) continue;
      const rise = introDone ? 1 : clamp01((clock - at * 55 - 350) / 500);
      const name = reg.name.toUpperCase();
      const count = String(reg.count);
      if (spaced) ctx.letterSpacing = '1.4px';
      const nameW = ctx.measureText(name).width;
      if (spaced) ctx.letterSpacing = '0px';
      const countW = ctx.measureText(count).width;
      headings.push({ at, x, y, name, count, nameW, rise, width: nameW + 6 + countW });
    }
    if (fit) spaceHeadings(headings, W);
    for (const { at, x, y, name, count, nameW, rise, width: full } of headings) {
      const reg = s.regions[at];
      const half = full / 2 + 4;
      const box = { x0: x - half, y0: y - 8, x1: x + half, y1: y + 8 };
      if (!free(box)) continue;
      boxes.push(box);
      const loud = reg.node >= 0 && (reg.node === focus || reg.node === cursor);
      const a = rise * (loud ? 1 : Math.max(0.5, regionVis[at]));
      ctx.textAlign = 'start';
      if (spaced) ctx.letterSpacing = '1.4px';
      text(ctx, name, x - full / 2, y, loud ? ink : soft, a);
      if (spaced) ctx.letterSpacing = '0px';
      text(ctx, count, x - full / 2 + nameW + 6, y, loud ? soft : muted, a * 0.9);
    }
    ctx.textAlign = 'start';

    if (namesReady) {
      // One name per word: Edge the app and Edge the browser are one name to a person.
      const usedText = new Set<string>();
      for (const i of [focus, cursor, hover]) if (i >= 0) usedText.add(labText[i].toLowerCase());
      if (focused) {
        // Around a focus, name what is lit, strongest first.
        for (let k = 0; k < labOrder.length && named < 24; k++) {
          const i = labOrder[k];
          if (!(litNodes as Uint8Array)[i] || want[i]) continue;
          const key = labText[i].toLowerCase();
          if (usedText.has(key)) continue;
          if (claim(i, false)) usedText.add(key);
        }
      } else {
        // Items wait for zoom: at a glance the map names buckets and bridges, then more as you come in.
        const closer = camera.z / fitZoom;
        const bar = 1.95 - (closer - 1) * 0.7;
        for (let k = 0; k < labOrder.length && named < 120; k++) {
          const i = labOrder[k];
          if (want[i]) continue;
          if (searching) {
            // A search names what it found, however small.
            if (!(highlight as Uint8Array)[i]) continue;
          } else if (s.kind[i] === KIND_ITEM && s.rank[i] < bar) continue;
          const key = labText[i].toLowerCase();
          if (usedText.has(key)) continue;
          if (claim(i, false)) usedText.add(key);
        }
      }
    }
    for (let i = 0; i < n; i++) {
      if (ease(lab, i, want[i], step)) moving = true;
      const a = lab[i];
      if (a <= 0.01) continue;
      const loud = i === focus || i === cursor || i === hover;
      const k = s.kind[i];
      ctx.font = loud ? LOUD : k === KIND_ITEM ? ITEM : NAME;
      const value = cut[i] && !loud ? cutText[i] : labText[i];
      const width = loud ? ctx.measureText(value).width : cut[i] ? cutWidth[i] : labWidth[i];
      const [x, y] = seat(i, labSide[i] || 1, width);
      // A name follows its node into the dark, but never so far that it cannot be read.
      const lit = loud ? 1 : Math.max(0.42, vis[i]);
      const colour = loud || k === KIND_ENTITY ? ink : k === KIND_TOPIC ? tints[s.region[i]] : soft;
      text(ctx, value, x, y, colour, a * born[i] * lit);
    }
    ctx.globalAlpha = 1;

    if (moving) dirty = true;
    return moving;
  };

  return {
    camera,
    get width() {
      return W;
    },
    get height() {
      return H;
    },
    setScene,
    recolor,
    setFocus(node, nodes, links, quiet = false) {
      focus = node;
      litNodes = node >= 0 ? nodes : null;
      litLinks = node >= 0 ? links : null;
      pulses = [];
      litCount = 0;
      if (scene && litLinks && !still && !quiet) {
        for (let l = 0; l < litLinks.length && litCount < 90; l++) {
          if (!litLinks[l]) continue;
          litCount++;
          // The light leaves the focused thing: out along its links, or in toward it.
          pulses.push({ link: l, age: -litCount * 6, outward: scene.links[l].item !== node });
        }
      }
      dirty = true;
    },
    setHover(node) {
      if (hover !== node) dirty = true;
      hover = node;
    },
    setCursor(node) {
      if (cursor !== node) dirty = true;
      cursor = node;
    },
    setHighlight(nodes) {
      highlight = nodes;
      dirty = true;
    },
    setFitZoom(zoom) {
      fitZoom = zoom || 1;
    },
    invalidate() {
      dirty = true;
    },
    frame,
    hit(px, py) {
      if (!scene) return -1;
      let best = -1;
      let bestD = Infinity;
      for (let i = 0; i < scene.nodes.length; i++) {
        const k = scene.kind[i];
        if (k === KIND_BUCKET || scene.region[i] < 0) continue;
        const d = Math.hypot(sx[i] - px, sy[i] - py);
        const reach = Math.max(7, (k === KIND_TOPIC ? size[i] * 0.7 : size[i] * 0.5) + 3);
        if (d > reach) continue;
        // An entity or a mark wins over the fine points packed around it.
        const score = d - (k === KIND_ITEM ? 0 : 6);
        if (score < bestD) {
          bestD = score;
          best = i;
        }
      }
      if (best >= 0) return best;
      // Not on a point: inside a bucket's disc is the bucket itself.
      for (const reg of scene.regions) {
        if (reg.node < 0) continue;
        const x = (reg.x - camera.x) * camera.z + W / 2;
        const y = (reg.y - camera.y) * camera.z + H / 2;
        if (Math.hypot(x - px, y - py) <= reg.radius * camera.z + 3) return reg.node;
      }
      return -1;
    },
    resize,
    destroy() {
      scene = null;
    }
  };
}
