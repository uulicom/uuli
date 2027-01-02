<script lang="ts">
  import { platform } from '#lib/platform.svelte.ts';
  import { onMount, untrack } from 'svelte';
  import { sourceLabel } from '#lib/reveal/sources.ts';
  import { plural } from '#lib/settings/words.ts';
  import { buildScene, type Scene } from './layout.ts';
  import MapDetail from './MapDetail.svelte';
  import { bucketName, litAround, rowsFor } from './neighbours.ts';
  import { createRenderer, type Camera, type MapRenderer } from './renderer.ts';
  import {
    KIND_BUCKET,
    KIND_ENTITY,
    KIND_OBSERVATION,
    KIND_TOPIC,
    type AroundLookup,
    type MemoryGraph,
    type Neighbourhood
  } from './types.ts';

  /**
   * The memory map: everything Uuli knows about a person, as buckets of fine
   * points around an open middle where the bridges between them live.
   *
   * It fills whatever box it is given. It draws only while something is
   * moving: the entrance, a glide to a focus, a drag. Left alone it draws
   * nothing, and `data-awake` on the root says which of the two it is doing.
   */
  let {
    graph,
    focus = null,
    onfocus = undefined,
    highlight = undefined,
    peek = null,
    onhover = undefined,
    panel = true,
    list = true,
    around = askEndpoint
  }: {
    graph: MemoryGraph;
    /** The node to focus, by id. The map follows it; `null` shows the whole map. */
    focus?: string | null;
    /** Every click on a node, and `null` when the focus is cleared from inside the map. */
    onfocus?: (id: string | null) => void;
    /** Ids to light, for a search. */
    highlight?: string[];
    /**
     * A node to light with its neighbours while the page points at its name, by id. The view
     * does not move and the focus stays what it was; `null` puts the focus's own light back.
     */
    peek?: string | null;
    /** The node under the pointer on the map, and `null` when it leaves. */
    onhover?: (id: string | null) => void;
    /** Whether the map shows its own panel beside a focus. A page with its own detail turns it off. */
    panel?: boolean;
    /**
     * Whether the map carries its own list of everything on it, for a screen reader. A page that
     * lists every name itself turns it off, so the names are not there twice.
     */
    list?: boolean;
    /** Reads one node's neighbourhood. Defaults to this Mac's `/api/graph?around=`. */
    around?: AroundLookup;
  } = $props();

  async function askEndpoint(id: string, depth: number): Promise<Neighbourhood> {
    const r = await fetch(`/api/graph?around=${encodeURIComponent(id)}&depth=${depth}`);
    if (!r.ok) throw new Error(`graph ${r.status}`);
    return (await r.json()) as Neighbourhood;
  }

  const PANEL_PX = 320;
  const PAD = 30;

  let root: HTMLDivElement | undefined = $state();
  let stage: HTMLDivElement | undefined = $state();
  let canvas: HTMLCanvasElement | undefined = $state();
  let renderer: MapRenderer | null = null;
  let ready = $state(false);
  let still = false;

  let scene = $state.raw<Scene | null>(null);
  let selected = $state<string | null>(null);
  let detail = $state.raw<Neighbourhood | null>(null);
  let loading = $state(false);
  let awake = $state(false);
  let wide = $state(true);
  let pointing = $state(false);
  let dragging = $state(false);
  let said = $state('');

  /** Where the keyboard is: a bucket, and a thing in it (-1 is the bucket itself). */
  let walk = $state<{ region: number; member: number } | null>(null);

  const selectedNode = $derived.by(() => {
    if (!selected) return null;
    const fromDetail = detail?.nodes.find((n) => n.id === selected);
    if (fromDetail) return fromDetail;
    const at = scene?.index.get(selected);
    return at === undefined || !scene ? null : scene.nodes[at];
  });
  const rows = $derived(scene && selected ? rowsFor(scene, selected, detail, platform.words) : []);
  const ring = $derived(
    scene
      ? scene.regions.map((_, i) => i).sort((a, b) => scene!.regions[a].hue - scene!.regions[b].hue)
      : []
  );
  const counts = $derived.by(() => {
    if (!scene) return { things: 0, bridges: 0, topics: 0 };
    let bridges = 0;
    let topics = 0;
    for (let i = 0; i < scene.kind.length; i++) {
      if (scene.kind[i] === KIND_ENTITY) bridges++;
      if (scene.kind[i] === KIND_TOPIC) topics++;
    }
    return { things: graph.kept, bridges, topics };
  });

  // ---- The one loop. It runs only while something moves. ----

  let raf = 0;
  let last = 0;
  let glide: { from: Camera; to: Camera; age: number; ms: number } | null = null;
  /** The person has moved the map by hand since the last glide: do not take it back from them. */
  let handled = false;
  let fitZ = 1;

  function wake() {
    if (raf || !renderer) return;
    last = performance.now();
    awake = true;
    raf = requestAnimationFrame(tick);
  }

  function tick(now: number) {
    const dt = Math.min(48, Math.max(0, now - last));
    last = now;
    if (!renderer) return;
    let moving = false;
    if (glide) {
      glide.age += dt;
      const p = Math.min(1, glide.age / glide.ms);
      const e = p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2;
      const cam = renderer.camera;
      cam.x = glide.from.x + (glide.to.x - glide.from.x) * e;
      cam.y = glide.from.y + (glide.to.y - glide.from.y) * e;
      // Zoom is eased in ratios, so coming in and going out feel the same speed.
      cam.z = glide.from.z * Math.pow(glide.to.z / glide.from.z, e);
      if (p >= 1) glide = null;
      else moving = true;
      renderer.invalidate();
    }
    if (renderer.frame(dt)) moving = true;
    if (moving) raf = requestAnimationFrame(tick);
    else {
      raf = 0;
      awake = false;
    }
  }

  function moveTo(to: Camera, ms = 720) {
    if (!renderer) return;
    if (still || ms === 0) {
      Object.assign(renderer.camera, to);
      glide = null;
      renderer.invalidate();
    } else glide = { from: { ...renderer.camera }, to, age: 0, ms };
    wake();
  }

  /** The camera that shows a box of the world in the part of the view the panel leaves free. */
  function frameFor(
    box: { minX: number; maxX: number; minY: number; maxY: number },
    panel: boolean,
    maxZoom = Infinity
  ): Camera {
    const W = renderer?.width || 1;
    const H = renderer?.height || 1;
    const side = panel && wide ? PANEL_PX + 12 : 0;
    const under = panel && !wide ? H * 0.46 : 0;
    const freeW = Math.max(120, W - side - PAD * 2);
    // The tally sits along the top and the controls along the bottom: the map is framed between.
    const top = 30;
    const foot = under ? 0 : 46;
    const freeH = Math.max(120, H - under - top - foot - PAD);
    const z = Math.min(
      maxZoom,
      freeW / Math.max(1, box.maxX - box.minX),
      freeH / Math.max(1, box.maxY - box.minY)
    );
    const rtl = root ? getComputedStyle(root).direction === 'rtl' : false;
    return {
      // The panel sits at the inline end: shift the world the other way by half its width.
      x: (box.minX + box.maxX) / 2 + ((rtl ? -1 : 1) * side) / 2 / z,
      y: (box.minY + box.maxY) / 2 + (under + foot - top) / 2 / z,
      z
    };
  }

  function fit(ms = 720) {
    if (!scene || !renderer) return;
    const cam = frameFor(scene.bounds, false);
    fitZ = cam.z;
    renderer.setFitZoom(fitZ);
    handled = false;
    moveTo(cam, ms);
  }

  // Explicit Fit always resets a manual zoom, even if closing the detail
  // panel resizes the canvas. Escape alone preserves a manually placed view.
  function fitAll() {
    handled = false;
    if (selected) choose(null, true);
    else fit();
  }

  // ---- Focus ----

  let ticket = 0;

  /** What is lit: the node the page points at when there is one, else the focus. */
  function light(quiet: boolean) {
    if (!scene || !renderer) return;
    const peeked = peek ? scene.index.get(peek) : undefined;
    const id = peeked !== undefined ? peek : selected;
    const at = peeked ?? (selected ? scene.index.get(selected) : undefined);
    if (at === undefined) renderer.setFocus(-1, null, null);
    else {
      const lit = litAround(scene, at, id === selected ? detail : null);
      renderer.setFocus(at, lit.nodes, lit.links, quiet);
    }
    wake();
  }

  /** Light the selected node's neighbourhood, and glide to it when asked. */
  function applyFocus(travel: boolean) {
    if (!scene || !renderer) return;
    const at = selected ? scene.index.get(selected) : undefined;
    light(false);
    if (at === undefined) {
      // A thing the map was not sent still has a bucket: go and stand by it.
      const slug = selectedNode?.bucket;
      const reg = slug ? scene.regions.find((r) => r.slug === slug) : undefined;
      if (travel && reg) {
        const m = reg.radius + 30;
        moveTo(
          frameFor(
            { minX: reg.x - m, maxX: reg.x + m, minY: reg.y - m, maxY: reg.y + m },
            panel,
            fitZ * 2.4
          )
        );
      }
      wake();
      return;
    }
    const lit = litAround(scene, at, detail);
    if (travel) {
      const box = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity };
      const grow = (x: number, y: number, m: number) => {
        box.minX = Math.min(box.minX, x - m);
        box.maxX = Math.max(box.maxX, x + m);
        box.minY = Math.min(box.minY, y - m);
        box.maxY = Math.max(box.maxY, y + m);
      };
      if (scene.kind[at] === KIND_BUCKET) {
        const reg = scene.regions[scene.region[at]];
        grow(reg.x, reg.y, reg.radius + 34);
      } else grow(scene.x[at], scene.y[at], 70);
      // Everything lit, with enough room around the thing itself that it never fills the view.
      const home = scene.kind[at] === KIND_BUCKET ? scene.region[at] : -1;
      for (let i = 0; i < lit.nodes.length; i++) {
        if (!lit.nodes[i] || scene.kind[i] === KIND_BUCKET) continue;
        // A bucket is framed with its bridges, not with every far place those bridges land.
        if (home >= 0 && scene.region[i] !== home && scene.kind[i] !== KIND_ENTITY) continue;
        grow(scene.x[i], scene.y[i], 26);
      }
      handled = false;
      moveTo(frameFor(box, panel, fitZ * 1.9));
    }
    wake();
  }

  function choose(id: string | null, tell: boolean) {
    if (tell) onfocus?.(id);
    if (id === selected) {
      if (id) applyFocus(true);
      return;
    }
    selected = id;
    detail = null;
    const mine = ++ticket;
    if (!id) {
      loading = false;
      light(false);
      if (!handled) fit();
      wake();
      return;
    }
    applyFocus(true);
    loading = true;
    // A bucket's own members are one step away; anything else reads two, to reach across an entity.
    around(id, id.startsWith('b:') ? 1 : 2)
      .then((found) => {
        if (mine !== ticket) return;
        detail = found;
        loading = false;
        // The answer can add a neighbour or two; light them, but do not move the view again.
        applyFocus(!scene?.index.has(id));
      })
      .catch(() => {
        if (mine === ticket) loading = false;
      });
  }

  // The page's `focus` leads; the map follows it.
  $effect(() => {
    const id = focus;
    if (!ready || !scene) return;
    untrack(() => {
      if (id !== selected) choose(id, false);
    });
  });

  // The page points at a name: light it here at once, without moving.
  $effect(() => {
    void peek;
    if (!ready || !scene) return;
    untrack(() => light(true));
  });

  $effect(() => {
    const ids = highlight;
    const s = scene;
    if (!ready || !s) return;
    untrack(() => {
      if (!ids || ids.length === 0) renderer?.setHighlight(null);
      else {
        const mask = new Uint8Array(s.nodes.length);
        for (const id of ids) {
          const at = s.index.get(id);
          if (at !== undefined) mask[at] = 1;
        }
        renderer?.setHighlight(mask);
      }
      wake();
    });
  });

  // A new graph is a new map. The entrance plays once per graph.
  $effect(() => {
    const g = graph;
    if (!ready) return;
    untrack(() => {
      if (!renderer) return;
      renderer.resize();
      const next = buildScene(g, renderer.width / Math.max(1, renderer.height));
      scene = next;
      walk = null;
      renderer.setScene(next, true);
      const cam = frameFor(next.bounds, false);
      fitZ = cam.z;
      renderer.setFitZoom(fitZ);
      Object.assign(renderer.camera, cam);
      handled = false;
      if (selected) applyFocus(true);
      wake();
    });
  });

  onMount(() => {
    if (!canvas || !root) return;
    still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    renderer = createRenderer(canvas, still);
    ready = true;
    const watch = new ResizeObserver(() => {
      if (!renderer || !renderer.resize()) return;
      wide = renderer.width >= 640;
      // The view changed size: hold the framing the person has, unless they never moved it.
      if (!handled && scene) {
        const cam = frameFor(scene.bounds, false);
        fitZ = cam.z;
        renderer.setFitZoom(fitZ);
        if (selected) applyFocus(true);
        else moveTo(cam, 0);
      }
      wake();
    });
    watch.observe(canvas);
    wide = renderer.width >= 640;
    function recolor() {
      renderer?.recolor();
      wake();
    }
    window.addEventListener('uuli-appearance', recolor);
    return () => {
      window.removeEventListener('uuli-appearance', recolor);
      watch.disconnect();
      cancelAnimationFrame(raf);
      raf = 0;
      renderer?.destroy();
      renderer = null;
    };
  });

  // ---- Moving the map by hand ----

  /**
   * Pans by screen pixels, and says whether anything moved. The map cannot be
   * pushed off its own edge, which is also what lets a scroll that has nowhere
   * left to go fall through to the page.
   */
  function pan(dx: number, dy: number): boolean {
    if (!renderer || !scene) return false;
    const cam = renderer.camera;
    const b = scene.bounds;
    const limit = (value: number, lo: number, hi: number, view: number) => {
      const half = view / 2 / cam.z;
      let min = lo + half - 60 / cam.z;
      let max = hi - half + 60 / cam.z;
      if (min > max) min = max = (lo + hi) / 2;
      return [Math.min(min, value), Math.max(max, value)] as const;
    };
    const [x0, x1] = limit(cam.x, b.minX, b.maxX, renderer.width);
    const [y0, y1] = limit(cam.y, b.minY, b.maxY, renderer.height);
    const nx = Math.min(x1, Math.max(x0, cam.x + dx / cam.z));
    const ny = Math.min(y1, Math.max(y0, cam.y + dy / cam.z));
    if (Math.abs(nx - cam.x) < 1e-4 && Math.abs(ny - cam.y) < 1e-4) return false;
    cam.x = nx;
    cam.y = ny;
    glide = null;
    handled = true;
    renderer.invalidate();
    wake();
    return true;
  }

  /** Zooms by a factor, keeping the world point under (px, py) where it is. */
  function zoomAt(factor: number, px: number, py: number, smooth = false) {
    if (!renderer) return;
    const cam = glide ? glide.to : renderer.camera;
    const z = Math.min(fitZ * 7, Math.max(fitZ * 0.7, cam.z * factor));
    if (z === cam.z) return;
    const ox = px - renderer.width / 2;
    const oy = py - renderer.height / 2;
    const to = {
      x: cam.x + ox / cam.z - ox / z,
      y: cam.y + oy / cam.z - oy / z,
      z
    };
    handled = true;
    if (smooth) moveTo(to, 260);
    else {
      glide = null;
      Object.assign(renderer.camera, to);
      renderer.invalidate();
      wake();
    }
  }

  const middle = () => [(renderer?.width ?? 0) / 2, (renderer?.height ?? 0) / 2] as const;

  let press: { x: number; y: number; id: number } | null = null;

  function local(e: { clientX: number; clientY: number }): [number, number] {
    const rect = (canvas as HTMLCanvasElement).getBoundingClientRect();
    return [e.clientX - rect.left, e.clientY - rect.top];
  }

  function onpointerdown(e: PointerEvent) {
    if (e.button !== 0 || !stage) return;
    press = { x: e.clientX, y: e.clientY, id: e.pointerId };
    stage.setPointerCapture(e.pointerId);
  }

  function onpointermove(e: PointerEvent) {
    if (!renderer) return;
    if (press) {
      const dx = e.clientX - press.x;
      const dy = e.clientY - press.y;
      if (!dragging && Math.hypot(dx, dy) < 4) return;
      dragging = true;
      press.x = e.clientX;
      press.y = e.clientY;
      pan(-dx, -dy);
      return;
    }
    const [x, y] = local(e);
    const at = renderer.hit(x, y);
    pointing = at >= 0;
    renderer.setHover(at);
    tellHover(at >= 0 && scene ? scene.nodes[at].id : null);
    wake();
  }

  let told: string | null = null;
  function tellHover(id: string | null) {
    if (id === told) return;
    told = id;
    onhover?.(id);
  }

  function onpointerup(e: PointerEvent) {
    if (!press || !renderer || !scene) return;
    stage?.releasePointerCapture(press.id);
    press = null;
    if (dragging) {
      dragging = false;
      return;
    }
    const [x, y] = local(e);
    const at = renderer.hit(x, y);
    if (at >= 0) {
      fromPanel = false;
      walk = null;
      renderer.setCursor(-1);
      choose(scene.nodes[at].id, true);
    } else if (selected) choose(null, true);
  }

  function onpointerleave() {
    if (press) return;
    pointing = false;
    renderer?.setHover(-1);
    tellHover(null);
    wake();
  }

  function onwheel(e: WheelEvent) {
    const [x, y] = local(e);
    if (e.ctrlKey || e.metaKey) {
      // A trackpad pinch arrives as a wheel with ctrl held.
      e.preventDefault();
      zoomAt(Math.exp(-e.deltaY * 0.012), x, y);
      return;
    }
    // The scroll wheel zooms at the pointer; dragging is the only way to move the map. A mouse
    // notch is about 100 pixels (or 3 lines), so it zooms about 14% a notch.
    e.preventDefault();
    const dy = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY;
    zoomAt(Math.exp(-dy * 0.0015), x, y);
  }

  // Safari and the Mac webview report a pinch as gesture events, not as a ctrl wheel.
  let pinch = 1;
  function ongesture(e: Event) {
    const g = e as Event & { scale: number; clientX: number; clientY: number };
    e.preventDefault();
    if (e.type === 'gesturestart') pinch = 1;
    else {
      const [x, y] = local(g);
      zoomAt(g.scale / pinch, x, y);
      pinch = g.scale;
    }
  }

  $effect(() => {
    const el = stage;
    if (!el) return;
    // Not passive: the map decides, event by event, whether the page may scroll.
    el.addEventListener('wheel', onwheel, { passive: false });
    el.addEventListener('gesturestart', ongesture);
    el.addEventListener('gesturechange', ongesture);
    return () => {
      el.removeEventListener('wheel', onwheel);
      el.removeEventListener('gesturestart', ongesture);
      el.removeEventListener('gesturechange', ongesture);
    };
  });

  // ---- The keyboard path: around the ring of buckets, then into one. ----

  function describe(at: number): string {
    if (!scene) return '';
    const n = scene.nodes[at];
    const where = bucketName(scene, n.bucket);
    if (n.type === 'entity') return `${n.label}. Seen across sources, in ${where}.`;
    if (n.type === 'observation') return `Uuli concluded: ${n.label}`;
    if (n.type === 'topic') return `${n.label}. A topic you return to, in ${where}.`;
    return `${n.label}. ${n.source ? sourceLabel(n.source, platform.words) : 'Item'}, in ${where}.`;
  }

  function step(to: { region: number; member: number }) {
    if (!scene || !renderer) return;
    walk = to;
    const reg = scene.regions[to.region];
    const at = to.member < 0 ? reg.node : reg.members[to.member];
    renderer.setCursor(at);
    said =
      to.member < 0
        ? `${reg.name}. Area with ${plural(reg.count, 'thing', 'things')}. Down arrow steps inside, Enter opens it.`
        : `${describe(at)} ${to.member + 1} of ${reg.members.length}.`;
    // Bring it into view if it is outside, without changing the zoom.
    const cam = renderer.camera;
    const wx = to.member < 0 ? reg.x : scene.x[at];
    const wy = to.member < 0 ? reg.y : scene.y[at];
    const px = (wx - cam.x) * cam.z + renderer.width / 2;
    const py = (wy - cam.y) * cam.z + renderer.height / 2;
    const edge = 48;
    const inside =
      px > edge && px < renderer.width - edge && py > edge && py < renderer.height - edge;
    if (!inside) moveTo({ x: wx, y: wy, z: cam.z }, 420);
    wake();
  }

  function onkeydown(e: KeyboardEvent) {
    if (!scene || !renderer || e.altKey || e.metaKey || e.ctrlKey) return;
    if (e.key === 'Escape') {
      if (walk && walk.member >= 0) step({ region: walk.region, member: -1 });
      else if (selected) {
        choose(null, true);
        stage?.focus();
      } else if (walk) {
        walk = null;
        renderer.setCursor(-1);
        said = 'The whole map.';
        wake();
      } else return;
      e.preventDefault();
      return;
    }
    // Everything else belongs to the map itself, not to the panel's own buttons.
    if (e.target !== stage) return;
    const count = ring.length;
    if (count === 0) return;
    const [mx, my] = middle();
    let used = true;
    if (e.key === '+' || e.key === '=') zoomAt(1.5, mx, my, true);
    else if (e.key === '-' || e.key === '_') zoomAt(1 / 1.5, mx, my, true);
    else if (e.key === '0') fitAll();
    else if (e.key === 'Enter' || e.key === ' ') {
      if (!walk) step({ region: ring[0], member: -1 });
      else {
        const reg = scene.regions[walk.region];
        const at = walk.member < 0 ? reg.node : reg.members[walk.member];
        if (at >= 0) choose(scene.nodes[at].id, true);
      }
    } else if (e.key === 'Home') step({ region: ring[0], member: -1 });
    else if (!walk) {
      if (e.key.startsWith('Arrow')) step({ region: ring[0], member: -1 });
      else used = false;
    } else if (walk.member < 0) {
      const place = ring.indexOf(walk.region);
      if (e.key === 'ArrowRight') step({ region: ring[(place + 1) % count], member: -1 });
      else if (e.key === 'ArrowLeft')
        step({ region: ring[(place - 1 + count) % count], member: -1 });
      else if (e.key === 'ArrowDown' && scene.regions[walk.region].members.length)
        step({ region: walk.region, member: 0 });
      else used = e.key === 'ArrowUp';
    } else {
      const size = scene.regions[walk.region].members.length;
      if (e.key === 'ArrowDown' || e.key === 'ArrowRight')
        step({ region: walk.region, member: (walk.member + 1) % size });
      else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
        // Up from the first thing is back out to the bucket.
        if (walk.member === 0 && e.key === 'ArrowUp') step({ region: walk.region, member: -1 });
        else step({ region: walk.region, member: (walk.member - 1 + size) % size });
      } else used = false;
    }
    if (used) e.preventDefault();
  }

  /** The last focus was picked from the panel's rows: the new panel takes the keyboard with it. */
  let fromPanel = $state(false);

  function ringRow(id: string | null) {
    const at = id && scene ? (scene.index.get(id) ?? -1) : -1;
    renderer?.setHover(at);
    wake();
  }
</script>

<!-- svelte-ignore a11y_no_static_element_interactions (Escape is caught here for the whole map, panel included; every control inside is a real button) -->
<div
  class={['mm', { embedded: !panel && !list }]}
  bind:this={root}
  data-awake={awake}
  data-focus={selected ?? ''}
  {onkeydown}
>
  <!-- svelte-ignore a11y_no_noninteractive_tabindex (the stage is the map's one keyboard stop: arrows walk it, as its label says) -->
  <div
    class={['stage', { pointing: pointing, dragging: dragging }]}
    bind:this={stage}
    role="application"
    tabindex="0"
    aria-label="Memory map. Arrow keys move between areas, down arrow steps into one, Enter opens what is selected, Escape steps back. Plus and minus zoom, zero shows everything."
    {onpointerdown}
    {onpointermove}
    {onpointerup}
    onpointercancel={onpointerup}
    {onpointerleave}
    ondblclick={(e) => zoomAt(1.7, ...local(e), true)}
  >
    <canvas bind:this={canvas} aria-hidden="true"></canvas>
  </div>

  {#if scene && counts.things === 0}
    <p class="empty">
      Nothing here yet. When Uuli has looked, this is where it draws what it found.
    </p>
  {/if}

  {#if scene && counts.things > 0}
    <p class="tally" aria-hidden="true">
      <strong>{counts.things.toLocaleString()}</strong>
      {counts.things === 1 ? 'thing' : 'things'}
      <span class="dot"></span>
      <strong>{scene.regions.length}</strong>
      {scene.regions.length === 1 ? 'area' : 'areas'}
      <span class="dot"></span>
      <strong>{counts.bridges.toLocaleString()}</strong> seen across sources
      {#if counts.topics}
        <span class="dot"></span>
        <strong>{counts.topics.toLocaleString()}</strong>
        {counts.topics === 1 ? 'topic' : 'topics'}
      {/if}
    </p>
  {/if}

  <div class={['bar', { beside: selectedNode !== null }]} hidden={counts.things === 0}>
    <div class="tools" role="group" aria-label="Map view">
      <button
        type="button"
        aria-label="Zoom out"
        onclick={() => zoomAt(1 / 1.5, ...middle(), true)}
      >
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" aria-hidden="true">
          <path d="M6 12h12" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
        </svg>
      </button>
      <button type="button" aria-label="Zoom in" onclick={() => zoomAt(1.5, ...middle(), true)}>
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" aria-hidden="true">
          <path
            d="M6 12h12M12 6v12"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
          />
        </svg>
      </button>
      <button type="button" class="fit pressable" aria-label="Fit the whole map" onclick={fitAll}>
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" aria-hidden="true">
          <path
            d="M4 9V6a2 2 0 0 1 2-2h3M15 4h3a2 2 0 0 1 2 2v3M20 15v3a2 2 0 0 1-2 2h-3M9 20H6a2 2 0 0 1-2-2v-3"
            stroke="currentColor"
            stroke-width="1.8"
            stroke-linecap="round"
          />
        </svg>
        <span>Fit</span>
      </button>
    </div>

    <p class="hint" aria-hidden="true">Arrows walk the map · Enter opens · Esc steps back</p>

    <ul class="legend" aria-hidden="true">
      <li><span class="k point"></span>A thing Uuli found</li>
      <li><span class="k bridge"></span>Seen by more than one source</li>
      {#if counts.topics}
        <li>
          <svg class="k" width="12" height="12" viewBox="0 0 24 24" fill="none">
            <circle cx="12" cy="12" r="10" stroke="currentColor" stroke-width="1.6" opacity="0.6" />
            <circle cx="12" cy="11" r="2.4" fill="currentColor" />
            <circle cx="7.6" cy="14.2" r="1.7" fill="currentColor" />
            <circle cx="16.2" cy="14.8" r="1.7" fill="currentColor" />
            <circle cx="14.6" cy="6.8" r="1.5" fill="currentColor" />
          </svg>A topic you return to
        </li>
      {/if}
      <li>
        <svg class="k" width="11" height="11" viewBox="0 0 24 24">
          <path
            d="M12 2c.8 6 3.2 8.2 10 10-6.8 1.8-9.2 4-10 10-.8-6-3.2-8.2-10-10 6.8-1.8 9.2-4 10-10Z"
            fill="currentColor"
          />
        </svg>Something Uuli concluded
      </li>
    </ul>
  </div>

  {#if selectedNode && panel}
    <div class={['side', { under: !wide }]}>
      {#key selectedNode.id}
        <MapDetail
          node={selectedNode}
          where={bucketName(scene, selectedNode.bucket)}
          {rows}
          {loading}
          grab={fromPanel}
          onpick={(id) => {
            fromPanel = true;
            choose(id, true);
          }}
          onpeek={ringRow}
          onclose={() => {
            choose(null, true);
            stage?.focus();
          }}
        />
      {/key}
    </div>
  {/if}

  <p class="sr" aria-live="polite">{said}</p>

  <!-- The same memory as a plain list, for a screen reader: every bucket, and everything in it. -->
  {#if scene && list}
    <nav class="sr" aria-label="Your memory as a list">
      <p>
        {plural(counts.things, 'thing', 'things')} in {plural(scene.regions.length, 'area')}, {counts.bridges}
        seen across sources.
      </p>
      {#each ring as at (scene.regions[at].slug)}
        {const reg = $derived(scene.regions[at])}
        <h3>{reg.name}, {plural(reg.count, 'thing', 'things')}</h3>
        <ul>
          {#each reg.members as i (scene.nodes[i].id)}
            {const n = $derived(scene.nodes[i])}
            <li>
              <button type="button" tabindex="-1" onclick={() => choose(n.id, true)}>
                {n.label}{scene.kind[i] === KIND_ENTITY
                  ? ', seen across sources'
                  : scene.kind[i] === KIND_TOPIC
                    ? ', a topic you return to'
                    : scene.kind[i] === KIND_OBSERVATION
                      ? ', concluded by Uuli'
                      : n.source
                        ? `, ${sourceLabel(n.source, platform.words)}`
                        : ''}
              </button>
            </li>
          {/each}
        </ul>
      {/each}
    </nav>
  {/if}
</div>

<style>
  .mm {
    position: relative;
    inline-size: 100%;
    block-size: 100%;
    min-block-size: 16rem;
    overflow: hidden;
    border-radius: inherit;
    isolation: isolate;
    container-type: size;
    /* A little light in the middle, where the bridges are, falling off to the section's own ground. */
    background: radial-gradient(
      ellipse 62% 70% at 50% 46%,
      color-mix(in oklab, var(--color-band-4) 7%, transparent),
      transparent 70%
    );
  }

  /* The Memory page gives the map a sized row above the selected item.
     At short window heights the toolbar must stay inside that row. */
  .mm.embedded {
    min-block-size: 0;
  }

  .stage {
    position: absolute;
    inset: 0;
    border-radius: inherit;
    touch-action: none;
    cursor: grab;
  }
  .stage.pointing {
    cursor: pointer;
  }
  .stage.dragging {
    cursor: grabbing;
  }
  .stage:focus-visible {
    outline: 2px solid var(--color-focus-ring);
    outline-offset: -2px;
  }
  canvas {
    display: block;
    inline-size: 100%;
    block-size: 100%;
  }

  .empty {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    margin: 0;
    padding: 2rem;
    text-align: center;
    font-size: var(--text-level-5);
    color: var(--color-content-muted);
    pointer-events: none;
  }

  .bar {
    position: absolute;
    inset-inline: 0.75rem;
    inset-block-end: 0.75rem;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 1rem;
    pointer-events: none;
  }
  .bar[hidden] {
    display: none;
  }
  .tools {
    display: flex;
    align-items: center;
    gap: 0.125rem;
    padding: 0.2rem;
    border-radius: 999px;
    border: 1px solid var(--color-border-subtle);
    background: color-mix(in oklab, var(--color-surface-card) 80%, transparent);
    backdrop-filter: blur(14px);
    -webkit-backdrop-filter: blur(14px);
    pointer-events: auto;
  }
  .tools button {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 0.35rem;
    min-inline-size: 1.85rem;
    block-size: 1.85rem;
    padding: 0 0.4rem;
    border: 0;
    border-radius: 999px;
    background: none;
    color: var(--color-content-secondary);
    font: inherit;
    font-size: var(--text-level-6);
    font-weight: 600;
    cursor: pointer;
    transition:
      color var(--motion-fast) ease-out,
      background-color var(--motion-fast) ease-out;
  }
  .tools button.fit {
    padding-inline: 0.55rem 0.7rem;
  }
  .tools button:hover {
    color: var(--color-content-primary);
    background: var(--color-surface-inset);
  }
  .tools button:focus-visible {
    outline: 2px solid var(--color-focus-ring);
    outline-offset: 1px;
  }

  .hint,
  .legend {
    margin: 0;
    font-size: var(--text-level-7);
    line-height: var(--text-level-7--line-height);
    color: var(--color-content-muted);
  }
  /* Shown only while the keyboard is on the map: nobody using a pointer needs it. */
  .hint {
    opacity: 0;
    transition: opacity var(--motion-base) ease-out;
  }
  .mm:has(.stage:focus-visible) .hint {
    opacity: 1;
  }
  .legend {
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: 0.3rem 0.9rem;
    padding: 0.45rem 0.75rem;
    border-radius: 999px;
    /* The map can be dragged under it: a little ground of its own keeps it readable. */
    background: color-mix(in oklab, var(--color-surface-sunken) 72%, transparent);
    backdrop-filter: blur(10px);
    -webkit-backdrop-filter: blur(10px);
    list-style: none;
  }
  .legend li {
    display: flex;
    align-items: center;
    gap: 0.35rem;
    white-space: nowrap;
  }
  .k {
    flex: none;
    color: var(--color-content-primary);
  }
  .k.point {
    inline-size: 0.3rem;
    block-size: 0.3rem;
    border-radius: 999px;
    background: var(--color-band-2);
    box-shadow: 0 0 0.35rem var(--color-band-2);
  }
  .k.bridge {
    inline-size: 0.5rem;
    block-size: 0.5rem;
    border-radius: 999px;
    background: var(--color-content-primary);
    box-shadow: 0 0 0.5rem 0.1rem color-mix(in oklab, var(--color-band-3) 80%, transparent);
  }

  /* A short map has no room for the key: the names on it say enough. */
  @container (max-height: 26rem) {
    .legend {
      display: none;
    }
  }

  /* The panel covers the inline end (or the foot, when narrow): the key steps aside, and the hint with it. */
  .bar.beside .legend,
  .bar.beside .hint {
    display: none;
  }

  /* The whole memory in one quiet line, where the eye starts. */
  .tally {
    position: absolute;
    inset-block-start: 0.9rem;
    inset-inline-start: 1.1rem;
    display: flex;
    align-items: center;
    gap: 0.45rem;
    margin: 0;
    font-size: var(--text-level-7);
    line-height: var(--text-level-7--line-height);
    letter-spacing: 0.04em;
    color: var(--color-content-muted);
    pointer-events: none;
    /* The map can be dragged under it, as under the key. */
    padding: 0.35rem 0.6rem;
    margin: -0.35rem -0.6rem;
    border-radius: 999px;
    background: color-mix(in oklab, var(--color-surface-sunken) 60%, transparent);
    backdrop-filter: blur(10px);
    -webkit-backdrop-filter: blur(10px);
  }
  .tally strong {
    font-weight: 700;
    font-variant-numeric: tabular-nums;
    color: var(--color-content-secondary);
  }
  .tally .dot {
    inline-size: 0.15rem;
    block-size: 0.15rem;
    border-radius: 999px;
    background: var(--color-content-disabled);
  }

  .side {
    position: absolute;
    inset-block: 0.75rem;
    inset-inline-end: 0.75rem;
    inline-size: min(20rem, calc(100% - 1.5rem));
    display: flex;
    flex-direction: column;
    justify-content: flex-start;
    pointer-events: none;
    z-index: 2;
  }
  .side > :global(*) {
    pointer-events: auto;
  }
  /* A narrow map: the panel becomes a sheet along the bottom. */
  .side.under {
    inset-block-start: auto;
    inset-inline: 0.75rem;
    inline-size: auto;
    max-block-size: 46%;
  }

  .sr {
    position: absolute;
    inline-size: 1px;
    block-size: 1px;
    margin: -1px;
    padding: 0;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
    border: 0;
  }
</style>
