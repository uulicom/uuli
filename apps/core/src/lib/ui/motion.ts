// Motion for Svelte transitions, which take numbers rather than the CSS motion tokens.
// Read once: a person who asked for less motion gets none.
import { cubicOut } from 'svelte/easing';
import type { TransitionConfig } from 'svelte/transition';

export const still =
  typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** A duration in ms, or 0 when the person asked for reduced motion. */
export const ms = (n: number) => (still ? 0 : n);

/** For `animate:flip`: neighbours closing a gap or making room. */
export const FLIP = { duration: ms(240), easing: cubicOut };

/**
 * Arrivals are quiet until a screen has drawn once, so opening a screen never plays every card
 * in. A screen calls `settle()` when it mounts; after that, a card that appears is news.
 */
let live = false;
export function settle(after = 500): () => void {
  live = false;
  const t = setTimeout(() => (live = true), after);
  return () => {
    clearTimeout(t);
    live = false;
  };
}

/** A new thing arriving with nothing to come from: it rises into its place. */
export function land(node: Element, { duration = 240 } = {}): TransitionConfig {
  const o = +getComputedStyle(node).opacity;
  return {
    duration: live ? ms(duration) : 0,
    easing: cubicOut,
    css: (t, u) => `opacity:${t * o}; translate:0 ${u * 8}px;`
  };
}

/** A thing leaving for good (done, removed): it lets go of its place and fades. */
export function leave(node: Element, { duration = 180 } = {}): TransitionConfig {
  const o = +getComputedStyle(node).opacity;
  return {
    duration: ms(duration),
    easing: cubicOut,
    css: (t) => `opacity:${t * o}; scale:${0.97 + 0.03 * t};`
  };
}

type Paired = (node: Element, params: { key: unknown }) => () => TransitionConfig;

/**
 * Two halves of one move, after Svelte's `crossfade`: an element leaving with a key and one
 * arriving with the same key are drawn as a single thing travelling between the two places.
 * `morph` also stretches it from the old size to the new (right for a plain highlight, wrong
 * for words); `fade` hands over by opacity (right for two different cards). With no partner,
 * `alone` says how it arrives or leaves.
 */
function pair(opts: {
  morph: boolean;
  fade: boolean;
  duration: (distance: number) => number;
  alone: (node: Element, arriving: boolean) => TransitionConfig;
}): [Paired, Paired] {
  const leaving = new Map<unknown, Element>();
  const arriving = new Map<unknown, Element>();
  function travel(other: Element, node: Element, intro: boolean): TransitionConfig {
    const from = other.getBoundingClientRect();
    const to = node.getBoundingClientRect();
    const dx = from.left - to.left;
    const dy = from.top - to.top;
    const dw = opts.morph && to.width ? from.width / to.width : 1;
    const dh = opts.morph && to.height ? from.height / to.height : 1;
    const style = getComputedStyle(node);
    const base = style.transform === 'none' ? '' : style.transform;
    const o = +style.opacity;
    // Two different cards hand over mid-flight: the one leaving stays whole for the first
    // third, so it reads as picked up and carried, never as a ghost over its neighbours.
    const hand = (u: number) => Math.min(1, Math.max(0, (u - 0.3) / 0.4));
    const shown = (t: number, u: number) =>
      !opts.fade ? (intro ? o : 0) : intro ? o * hand(t) : o * (1 - hand(u));
    // In the air it sits above what it passes, on a card's own ground (a plain row has none, and
    // would show its neighbours through), with a shadow that comes and goes.
    const lift = (t: number) => (opts.fade ? Math.sin(Math.PI * t) : 0);
    return {
      duration: opts.duration(Math.hypot(dx, dy)),
      easing: cubicOut,
      css: (t, u) =>
        `opacity:${shown(t, u)}; transform-origin:top left; ` +
        (opts.fade
          ? `z-index:5; border-radius:14px; background:var(--color-surface-card); box-shadow:0 ${12 * lift(t)}px ${28 * lift(t)}px rgb(0 0 0 / ${0.5 * lift(t)}); `
          : '') +
        `transform:${base} translate(${u * dx}px,${u * dy}px) ` +
        `scale(${t + (1 - t) * dw},${t + (1 - t) * dh});`
    };
  }
  const half =
    (mine: Map<unknown, Element>, theirs: Map<unknown, Element>, intro: boolean): Paired =>
    (node, params) => {
      mine.set(params.key, node);
      return () => {
        const other = theirs.get(params.key);
        if (other) {
          theirs.delete(params.key);
          return travel(other, node, intro);
        }
        // Nobody on the other side: it simply arrives or leaves.
        mine.delete(params.key);
        return opts.alone(node, intro);
      };
    };
  return [half(leaving, arriving, false), half(arriving, leaving, true)];
}

/**
 * The carry: one thing seen moving from where it was to where it now lives ("I'll do it" takes
 * a card from Waiting on you into You're on it; a new due date takes it to its day). Give the
 * leaving and the arriving element the same key. With no partner, a thing lands or leaves.
 */
export const [send, receive] = pair({
  morph: false,
  fade: true,
  duration: (d) => ms(Math.min(460, Math.max(240, 200 + d * 0.3))),
  alone: (node, intro) => (intro ? land(node) : leave(node))
});

/**
 * The glide: one highlight that moves to the place you chose (the sidebar's "you are here",
 * the list's jump links) instead of one going out and another coming on.
 */
export const [glideFrom, glideTo] = pair({
  morph: true,
  fade: false,
  duration: () => ms(220),
  alone: () => ({ duration: 0 })
});

/**
 * Keeps a block's height moving smoothly when what is inside it comes or goes, so the rest of
 * the screen glides instead of jumping. Put it on a wrapper whose one child holds the content:
 * the child takes its new height at once, and the wrapper follows it.
 */
export function smoothHeight(node: HTMLElement) {
  const inner = node.firstElementChild as HTMLElement | null;
  if (still || !inner || typeof ResizeObserver === 'undefined') return;
  let last = inner.offsetHeight;
  let running: Animation | undefined;
  const watch = new ResizeObserver(() => {
    const next = inner.offsetHeight;
    if (!live || Math.abs(next - last) < 2) {
      last = next;
      return;
    }
    // From wherever the wrapper is now (mid-flight included) to the new height.
    const from = running ? node.getBoundingClientRect().height : last;
    running?.cancel();
    last = next;
    const a = node.animate([{ blockSize: `${from}px` }, { blockSize: `${next}px` }], {
      // The same time and curve as `FLIP`, so rows inside and the edge around them move as one.
      duration: FLIP.duration,
      easing: 'cubic-bezier(0.33, 1, 0.68, 1)'
    });
    running = a;
    a.onfinish = a.oncancel = () => {
      if (running === a) running = undefined;
    };
  });
  watch.observe(inner);
  return { destroy: () => watch.disconnect() };
}
