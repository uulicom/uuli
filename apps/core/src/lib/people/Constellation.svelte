<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import Face from './Face.svelte';
  import { layout, links as readLinks } from './layout.ts';
  import type { FaceSource, Person } from './types.ts';
  import { circleOf, firstName } from './words.ts';

  /**
   * The owner's people as a constellation around the owner. The middle is left
   * open for the owner; each person is a face
   * sized by how often they are in the photos, and people photographed together
   * are joined by a line of light, heavier the more photos they share.
   *
   * It moves when there is news and then goes to sleep: faces leave the centre and
   * swing out to their places, the lines draw in behind them and each carries
   * one spark across, everything drifts for a few seconds, and the loop stops.
   * Saying who someone is, or picking someone, wakes it for a moment.
   * `data-awake` on the root says which of the two it is doing. With reduced
   * motion it is simply there, still.
   *
   * It is a picture: the faces are not in the tab order and the whole stage is
   * hidden from a screen reader. The host lists the same people as real
   * controls beside it.
   */
  let {
    people,
    face,
    selected = null,
    onselect = undefined,
    hub = 120,
    interactive = true,
    labels = true,
    paused = false
  }: {
    people: Person[];
    face: FaceSource;
    selected?: string | null;
    onselect?: (id: string | null) => void;
    /** The centre's diameter in pixels: the open middle. */
    hub?: number;
    /** Off: nothing can be picked (the reveal's scene). */
    interactive?: boolean;
    labels?: boolean;
    paused?: boolean;
  } = $props();

  const ARRIVE = 1150;
  const GLIDE = 1000;
  const DRAW = 760;
  const SPARK = 1100;
  const DRIFT_HOLD = 6500;
  const DRIFT_FADE = 5000;
  const TAU = Math.PI * 2;

  let root: HTMLDivElement | undefined = $state();
  let canvas: HTMLCanvasElement | undefined = $state();
  let els: (HTMLElement | undefined)[] = $state([]);
  let width = $state(0);
  let height = $state(0);
  let awake = $state(false);
  let ready = $state(false);

  const spots = $derived(layout(people, width, height, hub, labels));
  const pairs = $derived(readLinks(people));
  const chosen = $derived(selected ? people.findIndex((p) => p.id === selected) : -1);
  /** Who the chosen person is photographed with: they stay lit beside them. */
  const near = $derived.by(() => {
    const out = new Set<number>();
    if (chosen < 0) return out;
    for (const l of pairs) {
      if (l.a === chosen) out.add(l.b);
      if (l.b === chosen) out.add(l.a);
    }
    return out;
  });

  const still =
    typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // ---- The loop's own numbers. Plain variables: read and written every frame. ----
  let ctx: CanvasRenderingContext2D | null = null;
  let dpr = 1;
  let raf = 0;
  let last = 0;
  let clock = 0;
  let glideT = GLIDE;
  let wokeAt = 0;
  const fromX: number[] = [];
  const fromY: number[] = [];
  const toX: number[] = [];
  const toY: number[] = [];
  const curX: number[] = [];
  const curY: number[] = [];
  const settled: boolean[] = [];
  let lit: number[] = [];
  let drawn: boolean[] = [];
  let sparkAt: number[] = [];
  let palette: [number, number, number][] = [];
  let sprites: HTMLCanvasElement[] = [];

  const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
  const easeOut = (p: number) => 1 - Math.pow(1 - p, 3);
  const easeInOut = (p: number) => (p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2);
  const back = (p: number) => 1 + 2.2 * Math.pow(p - 1, 3) + 1.2 * Math.pow(p - 1, 2);

  /** When a face leaves the centre: one after another, strongest first, never a long queue. */
  const delay = (i: number) => 260 + i * Math.min(130, 1700 / Math.max(1, people.length));

  function rgb(color: string): [number, number, number] {
    const hex = color.trim().replace('#', '');
    if (!/^[0-9a-f]{6}$/i.test(hex)) return [247, 249, 253];
    return [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
  }
  const ink = (band: number, alpha: number) => {
    const [r, g, b] = palette[band] ?? palette[0];
    return `rgba(${r},${g},${b},${alpha})`;
  };

  /** A soft dot, as the reveal's field draws them: a hot core falling off into its band. */
  function sprite([r, g, b]: [number, number, number]): HTMLCanvasElement {
    const c = document.createElement('canvas');
    c.width = c.height = 32;
    const k = c.getContext('2d');
    if (!k) return c;
    const grad = k.createRadialGradient(16, 16, 0, 16, 16, 16);
    grad.addColorStop(0, 'rgba(255,255,255,1)');
    grad.addColorStop(0.16, `rgba(${r},${g},${b},1)`);
    grad.addColorStop(0.42, `rgba(${r},${g},${b},0.32)`);
    grad.addColorStop(1, `rgba(${r},${g},${b},0)`);
    k.fillStyle = grad;
    k.fillRect(0, 0, 32, 32);
    return c;
  }

  // The dust between the faces: fine dots on slow orbits. The same every time (a fixed seed).
  const dust = (() => {
    let s = 20261119;
    const rnd = () => {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };
    return Array.from({ length: 120 }, () => ({
      angle: rnd() * TAU,
      u: 0.22 + Math.sqrt(rnd()) * 0.9,
      size: 1.6 + rnd() * 3.4,
      band: Math.floor(rnd() * 4),
      phase: rnd() * TAU,
      speed: 0.5 + rnd()
    }));
  })();
  let dustTurn = 0;

  function kick() {
    if (raf || paused) return;
    last = performance.now();
    awake = true;
    raf = requestAnimationFrame(tick);
  }

  /** Something happened: drift again for a while. */
  function wake() {
    wokeAt = clock;
    kick();
  }

  function tick(now: number) {
    raf = 0;
    const dt = Math.min(100, now - last);
    last = now;
    if (paused) {
      awake = false;
      return;
    }
    if (frame(dt)) raf = requestAnimationFrame(tick);
    else awake = false;
  }

  /** A point on the curve between two faces, bowed away from the owner. */
  function along(k: number, t: number, cx: number, cy: number): [number, number] {
    const l = pairs[k];
    const ax = curX[l.a];
    const ay = curY[l.a];
    const bx = curX[l.b];
    const by = curY[l.b];
    const mx = (ax + bx) / 2;
    const my = (ay + by) / 2;
    const len = Math.hypot(bx - ax, by - ay) || 1;
    let ox = mx - cx;
    let oy = my - cy;
    const o = Math.hypot(ox, oy);
    if (o < 12) {
      // Straight across the owner: bow to one side instead.
      ox = -(by - ay);
      oy = bx - ax;
    }
    const on = Math.hypot(ox, oy) || 1;
    // A chord that would cross the owner bows further, so the light goes round the centre.
    const reach = Math.abs((bx - ax) * (ay - cy) - (ax - cx) * (by - ay)) / len;
    const bow = len * 0.18 + Math.max(0, hub * 1.05 - (o < 12 ? 0 : reach)) * 1.5;
    const qx = mx + (ox / on) * bow;
    const qy = my + (oy / on) * bow;
    const m = 1 - t;
    return [m * m * ax + 2 * m * t * qx + t * t * bx, m * m * ay + 2 * m * t * qy + t * t * by];
  }

  function frame(dt: number): boolean {
    const n = Math.min(people.length, spots.length);
    if (!ctx || !canvas || !width || !n) return false;
    clock += dt;
    glideT += dt;
    const cx = width / 2;
    const cy = height / 2;
    const g = still ? 1 : easeInOut(clamp01(glideT / GLIDE));
    const since = clock - wokeAt;
    const env = still
      ? 0
      : since < DRIFT_HOLD
        ? 1
        : 1 - easeInOut(clamp01((since - DRIFT_HOLD) / DRIFT_FADE));
    let moving = !still && (glideT < GLIDE || env > 0);
    dustTurn += dt * 0.000035 * env;

    const arrived: number[] = [];
    for (let i = 0; i < n; i++) {
      const a = still ? 1 : clamp01((clock - delay(i)) / ARRIVE);
      const e = easeOut(a);
      arrived.push(e);
      if (a < 1) moving = true;
      const tx = fromX[i] + (toX[i] - fromX[i]) * g;
      const ty = fromY[i] + (toY[i] - fromY[i]) * g;
      // Out of the centre on a short spiral, not a straight line.
      const dx = tx - cx;
      const dy = ty - cy;
      const turn = (1 - e) * 1.05;
      const cos = Math.cos(turn);
      const sin = Math.sin(turn);
      const f = 0.7 + ((i * 37) % 10) / 16;
      const sway = 4.5 * env * e;
      const x = cx + (dx * cos - dy * sin) * e + Math.sin(clock * 0.00046 * f + i * 1.7) * sway;
      const y = cy + (dx * sin + dy * cos) * e + Math.cos(clock * 0.00039 * f + i * 2.3) * sway;
      curX[i] = x;
      curY[i] = y;
      const el = els[i];
      if (!el) continue;
      const r = spots[i].r;
      el.style.translate = `${(x - r).toFixed(2)}px ${(y - r).toFixed(2)}px`;
      if (a < 1) {
        settled[i] = false;
        el.style.opacity = String(Math.min(1, a * 2.2));
        el.style.scale = String(0.35 + 0.65 * back(a));
      } else if (!settled[i]) {
        // Arrived: the page's own styles (dimming, the hover) take over from here.
        settled[i] = true;
        el.style.opacity = '';
        el.style.scale = '';
      }
    }
    if (!ready) ready = true;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineCap = 'round';

    // Dust first, under everything.
    const dustIn = still ? 1 : clamp01(clock / 1800);
    const a_ = width / 2 - 10;
    const b_ = height / 2 - 10;
    for (const d of dust) {
      const ang = d.angle + dustTurn * d.speed * TAU;
      const x = cx + Math.cos(ang) * d.u * a_;
      const y = cy + Math.sin(ang) * d.u * b_;
      if (x < 0 || x > width || y < 0 || y > height) continue;
      const tw = 0.5 + 0.5 * Math.sin(d.phase + clock * 0.0008 * d.speed);
      ctx.globalAlpha = (0.16 + 0.42 * tw) * dustIn;
      ctx.drawImage(sprites[d.band], x - d.size / 2, y - d.size / 2, d.size, d.size);
    }
    ctx.globalAlpha = 1;

    // A fine spoke from the owner to each person: everyone here is in the owner's photos.
    const most = Math.log(Math.max(2, ...people.map((p) => p.photos)) + 1);
    for (let i = 0; i < n; i++) {
      const e = arrived[i];
      if (e <= 0.05) continue;
      const dx = curX[i] - cx;
      const dy = curY[i] - cy;
      const d = Math.hypot(dx, dy) || 1;
      const r0 = hub * 0.56;
      const r1 = d - spots[i].r - 4;
      if (r1 <= r0) continue;
      const strength = Math.log(people[i].photos + 1) / most;
      const dimmed = chosen >= 0 && chosen !== i && !near.has(i) ? 0.3 : chosen === i ? 1.8 : 1;
      const x0 = cx + (dx / d) * r0;
      const y0 = cy + (dy / d) * r0;
      const x1 = cx + (dx / d) * r1;
      const y1 = cy + (dy / d) * r1;
      const grad = ctx.createLinearGradient(x0, y0, x1, y1);
      grad.addColorStop(0, ink(spots[i].band, 0));
      grad.addColorStop(
        1,
        ink(spots[i].band, Math.min(0.8, (0.08 + 0.13 * strength) * e * dimmed))
      );
      ctx.strokeStyle = grad;
      ctx.lineWidth = 0.6 + strength * 0.6;
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();
    }

    // The lines between people photographed together.
    for (let k = 0; k < pairs.length; k++) {
      const l = pairs[k];
      if (l.a >= n || l.b >= n) continue;
      const begins = Math.max(delay(l.a), delay(l.b)) + ARRIVE * 0.72 + Math.min(k, 14) * 70;
      const p = still ? 1 : easeInOut(clamp01((clock - begins) / DRAW));
      const want = chosen < 0 ? 1 : l.a === chosen || l.b === chosen ? 1.5 : 0.16;
      const have = lit[k] ?? 1;
      lit[k] = still || Math.abs(want - have) < 0.01 ? want : have + (want - have) * 0.14;
      if (lit[k] !== want) moving = true;
      if (p <= 0) {
        moving = true;
        continue;
      }
      if (p < 1) moving = true;
      else if (!drawn[k]) {
        drawn[k] = true;
        if (!still) sparkAt[k] = clock;
      }
      const len = Math.hypot(curX[l.b] - curX[l.a], curY[l.b] - curY[l.a]) || 1;
      const t0 = Math.min(0.45, (spots[l.a].r + 5) / len);
      const t1 = Math.max(0.55, 1 - (spots[l.b].r + 5) / len);
      const end = t0 + (t1 - t0) * p;
      const [sx, sy] = along(k, t0, cx, cy);
      const [ex, ey] = along(k, t1, cx, cy);
      const grad = ctx.createLinearGradient(sx, sy, ex, ey);
      // Context, not subject: the lines stay quiet under the faces.
      const alpha = Math.min(1, (0.1 + 0.25 * l.weight) * lit[k]);
      grad.addColorStop(0, ink(spots[l.a].band, alpha));
      grad.addColorStop(1, ink(spots[l.b].band, alpha));
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      const steps = 22;
      for (let s = 1; s <= steps; s++) {
        const [x, y] = along(k, t0 + ((end - t0) * s) / steps, cx, cy);
        ctx.lineTo(x, y);
      }
      ctx.strokeStyle = grad;
      // A wide soft pass under a fine bright one: light, not a ruled line.
      ctx.globalAlpha = 0.14;
      ctx.lineWidth = 2 + l.weight * 3;
      ctx.stroke();
      ctx.globalAlpha = 1;
      ctx.lineWidth = 0.6 + l.weight * 0.9;
      ctx.stroke();

      const at = sparkAt[k];
      if (at !== undefined) {
        const q = (clock - at) / SPARK;
        if (q >= 0 && q < 1) {
          moving = true;
          const [x, y] = along(k, t0 + (t1 - t0) * easeInOut(q), cx, cy);
          const size = 8 + l.weight * 7;
          ctx.globalAlpha = Math.sin(Math.PI * q) * 0.8;
          ctx.drawImage(sprites[spots[l.b].band], x - size / 2, y - size / 2, size, size);
          ctx.globalAlpha = 1;
        } else if (q < 0) moving = true;
      }
    }

    // Each face leaves the centre with a short tail of dots behind it.
    if (!still) {
      for (let i = 0; i < n; i++) {
        const a = clamp01((clock - delay(i)) / ARRIVE);
        if (a <= 0 || a >= 1) continue;
        const dx = toX[i] - cx;
        const dy = toY[i] - cy;
        for (let t = 1; t <= 9; t++) {
          const e = easeOut(Math.max(0, a - t * 0.035));
          const turn = (1 - e) * 1.05;
          const x = cx + (dx * Math.cos(turn) - dy * Math.sin(turn)) * e;
          const y = cy + (dx * Math.sin(turn) + dy * Math.cos(turn)) * e;
          const size = Math.max(2, spots[i].r * 0.36 - t * 1.6);
          ctx.globalAlpha = (1 - t / 10) * (1 - a) * 0.9;
          ctx.drawImage(sprites[(spots[i].band + t) % 4], x - size / 2, y - size / 2, size, size);
        }
      }
      ctx.globalAlpha = 1;
    }
    return moving;
  }

  function resize() {
    if (!root || !canvas) return;
    const rect = root.getBoundingClientRect();
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.round(rect.width * dpr);
    const h = Math.round(rect.height * dpr);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    width = rect.width;
    height = rect.height;
  }

  onMount(() => {
    if (!canvas || !root) return;
    ctx = canvas.getContext('2d');
    function recolor() {
      const style = getComputedStyle(document.documentElement);
      palette = [1, 2, 3, 4].map((b) => rgb(style.getPropertyValue(`--color-band-${b}`)));
      sprites = palette.map(sprite);
      wake();
    }
    recolor();
    window.addEventListener('uuli-appearance', recolor);
    const watch = new ResizeObserver(resize);
    watch.observe(root);
    resize();
    return () => {
      window.removeEventListener('uuli-appearance', recolor);
      watch.disconnect();
      cancelAnimationFrame(raf);
      raf = 0;
    };
  });

  // New places (a new box, or someone was told apart): everyone glides from where they are.
  $effect(() => {
    const next = spots;
    const w = width;
    untrack(() => {
      if (!w) return;
      const cx = w / 2;
      const cy = height / 2;
      const g = easeInOut(clamp01(glideT / GLIDE));
      const fresh = toX.length === 0;
      const moved = next.some(
        (s, i) =>
          toX[i] === undefined || Math.abs(toX[i] - s.x) >= 0.5 || Math.abs(toY[i] - s.y) >= 0.5
      );
      if (moved) {
        next.forEach((s, i) => {
          if (toX[i] === undefined) {
            fromX[i] = toX[i] = s.x;
            fromY[i] = toY[i] = s.y;
            curX[i] = cx;
            curY[i] = cy;
            return;
          }
          // Anyone mid-glide goes on from where the glide has brought them.
          fromX[i] = fromX[i] + (toX[i] - fromX[i]) * g;
          fromY[i] = fromY[i] + (toY[i] - fromY[i]) * g;
          toX[i] = s.x;
          toY[i] = s.y;
        });
        glideT = fresh || still ? GLIDE : 0;
      }
      if (still) frameOnce();
      else wake();
    });
  });

  function frameOnce() {
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      frame(0);
    });
  }

  // Someone was picked: their lines brighten, and a spark runs each of them once.
  $effect(() => {
    const at = chosen;
    untrack(() => {
      if (!width) return;
      if (still) return frameOnce();
      if (at >= 0) {
        let order = 0;
        pairs.forEach((l, k) => {
          if (drawn[k] && (l.a === at || l.b === at)) sparkAt[k] = clock + order++ * 90;
        });
      }
      kick();
    });
  });

  // A different set of pairs is a different sky: its lines draw again.
  $effect(() => {
    void pairs;
    untrack(() => {
      lit = [];
      drawn = [];
      sparkAt = [];
    });
  });

  $effect(() => {
    if (!paused) untrack(kick);
  });
</script>

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
<!-- A picture, hidden from assistive technology: the host's list is how the same people are reached by keyboard. -->
<div
  class={['sky', { picking: chosen >= 0 }]}
  bind:this={root}
  aria-hidden="true"
  inert={!interactive}
  data-awake={awake}
  data-ready={ready ? '' : undefined}
  onclick={(event) => {
    if (interactive && event.target === event.currentTarget) onselect?.(null);
  }}
>
  <canvas bind:this={canvas}></canvas>
  {#each people as person, i (person.id)}
    {const spot = $derived(spots[i])}
    <button
      type="button"
      class={[
        'face',
        { known: !!circleOf(person.relationship), sel: chosen === i, near: near.has(i) }
      ]}
      tabindex="-1"
      bind:this={els[i]}
      style:--r="{spot?.r ?? 0}px"
      style:--band="var(--color-band-{(spot?.band ?? 0) + 1})"
      data-person={i}
      onclick={() => onselect?.(chosen === i ? null : person.id)}
    >
      <span class="disc">
        <Face src={face(person)} name={person.name} />
        <span class="ring"></span>
      </span>
      {#if labels}<span class="name">{firstName(person.name)}</span>{/if}
    </button>
  {/each}
</div>

<style>
  .sky {
    position: relative;
    inline-size: 100%;
    block-size: 100%;
    /* A drawn stage: its coordinates are the canvas's, whichever way the page reads. */
    direction: ltr;
  }
  canvas {
    position: absolute;
    inset: 0;
    inline-size: 100%;
    block-size: 100%;
    pointer-events: none;
  }
  .sky:not([data-ready]) .face {
    visibility: hidden;
  }

  .face {
    position: absolute;
    inset-block-start: 0;
    inset-inline-start: 0;
    inline-size: calc(var(--r) * 2);
    block-size: calc(var(--r) * 2);
    padding: 0;
    border: 0;
    border-radius: 999px;
    background: none;
    color: inherit;
    font: inherit;
    cursor: pointer;
    /* Its own layer: the loop moves it every frame, and a glowing ring is dear to repaint. */
    will-change: translate;
    transition: opacity var(--motion-slow) ease-out;
  }
  .sky[inert] .face {
    cursor: default;
  }
  .disc {
    position: absolute;
    inset: 0;
    border-radius: 999px;
    box-shadow: 0 0.4rem 1.4rem -0.4rem var(--color-surface-sunken);
    transition: scale var(--motion-base) var(--ease-out-soft);
  }
  .face:hover .disc,
  .face.sel .disc {
    scale: 1.07;
  }

  /* The ring: a hairline for someone not yet told apart, a band of light once they are. */
  .ring {
    position: absolute;
    inset: -3px;
    border-radius: 999px;
    border: 1.5px solid color-mix(in oklab, var(--color-content-primary) 26%, transparent);
    transition:
      border-color var(--motion-slow) ease-out,
      box-shadow var(--motion-slow) ease-out;
  }
  .known .ring {
    border-color: var(--band);
    box-shadow:
      0 0 0 1px color-mix(in oklab, var(--band) 28%, transparent),
      0 0 1.2rem -0.1rem color-mix(in oklab, var(--band) 75%, transparent),
      inset 0 0 0.5rem -0.1rem color-mix(in oklab, var(--band) 60%, transparent);
    animation: pc-known 900ms var(--ease-out-soft) both;
  }
  .sel .ring {
    border-color: var(--color-content-primary);
    box-shadow:
      0 0 0 1px color-mix(in oklab, var(--band) 60%, transparent),
      0 0 1.6rem 0 color-mix(in oklab, var(--band) 70%, transparent);
  }
  @keyframes pc-known {
    0% {
      scale: 1.28;
      opacity: 0;
      filter: brightness(2.2);
    }
    40% {
      opacity: 1;
    }
    100% {
      scale: 1;
      opacity: 1;
      filter: brightness(1);
    }
  }

  /* With someone picked, the people they are not photographed with step back. */
  .picking .face:not(.sel, .near) {
    opacity: 0.4;
  }

  .name {
    position: absolute;
    inset-block-start: calc(100% + 0.4rem);
    inset-inline-start: 50%;
    translate: -50% 0;
    white-space: nowrap;
    font-size: var(--text-level-6);
    line-height: var(--text-level-6--line-height);
    font-weight: 600;
    color: var(--color-content-secondary);
    text-shadow: 0 1px 6px var(--color-surface-page);
    transition: color var(--motion-base) ease-out;
  }
  .face:hover .name,
  .sel .name {
    color: var(--color-content-primary);
  }

  @media (prefers-reduced-motion: reduce) {
    .known .ring {
      animation: none;
    }
    .disc {
      transition: none;
    }
  }
</style>
