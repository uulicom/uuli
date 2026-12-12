// Picking a thing up from one bucket and putting it in another. Pointer events, not
// the browser's own drag, so it is smooth in the Mac window: a press that moves a few pixels
// becomes a carry, a press that does not is still a click. The keyboard has the same carry:
// Space picks a thing up, the arrow keys choose a bucket, Enter drops, Escape puts it back.
// The screen says which buckets accept what and does the drop (`dropsOn`); the cards read
// `carry.now` to light the bucket under the pointer and mark where the thing came from.
import type { Member, Source } from './types.ts';

export type Carried =
  { type: 'member'; member: Member } | { type: 'source'; source: Source } | { type: 'bucket' };

export interface Carry {
  carried: Carried;
  /** The bucket it was picked up from (or the bucket itself). */
  from: string;
  /** What it is called, for the label that follows the pointer. */
  label: string;
  x: number;
  y: number;
  /** The bucket it would land in now. */
  over: string | null;
  /** For a whole bucket: put it inside the one under it, or join it into it. */
  zone: 'nest' | 'merge';
  /** Carried with the keyboard: there is no pointer to follow. */
  keys: boolean;
}

/** `said` is read out by the screen's live region. */
export const carry = $state<{ now: Carry | null; said: string }>({ now: null, said: '' });

interface Rules {
  accepts: (c: Carry, bucket: string) => boolean;
  /** The buckets it could go to, in the order they are on screen. */
  targets: (c: Carry) => string[];
  name: (bucket: string) => string;
  drop: (c: Carry & { over: string }) => void;
}
let rules: Rules | null = null;
/** The screen's side of the carry. Returns the undo. */
export function dropsOn(r: Rules) {
  rules = r;
  return () => {
    if (rules === r) rules = null;
    end();
  };
}

type What = () => Pick<Carry, 'carried' | 'from' | 'label'>;

let stopKeys: (() => void) | null = null;
function end() {
  carry.now = null;
  delete document.documentElement.dataset.carrying;
  stopKeys?.();
  stopKeys = null;
}

const card = (id: string) =>
  document.querySelector<HTMLElement>(`[data-bucket="${CSS.escape(id)}"]`);

/** The bucket under a point that accepts it: the innermost first, then the ones around it. */
function under(c: Carry, x: number, y: number) {
  const hit = document.elementFromPoint(x, y);
  let at = hit?.closest<HTMLElement>('[data-bucket]') ?? null;
  while (at && !rules?.accepts(c, at.dataset.bucket!))
    at = at.parentElement?.closest<HTMLElement>('[data-bucket]') ?? null;
  const zone = hit?.closest<HTMLElement>('[data-zone]')?.dataset.zone;
  return { over: at?.dataset.bucket ?? null, zone: zone === 'merge' ? 'merge' : 'nest' } as const;
}

let pressed = false;
/**
 * Makes a thing something you can pick up with the pointer. `what` says what it is when the
 * carry starts. A whole bucket needs a longer pull than a thing in it, so it is not moved by
 * a careless click.
 */
export function carriable(node: HTMLElement, what: What) {
  function down(e: PointerEvent) {
    if (e.button !== 0 || pressed || !rules) return;
    if ((e.target as Element).closest('input, textarea, select, [data-no-carry]')) return;
    // The innermost thing under the pointer is the one picked up.
    pressed = true;
    const start = { x: e.clientX, y: e.clientY };
    const { carried, from, label } = what();
    const pull = carried.type === 'bucket' ? 12 : 5;
    let c: Carry | null = null;

    function move(m: PointerEvent) {
      if (!c) {
        if (Math.hypot(m.clientX - start.x, m.clientY - start.y) < pull) return;
        end();
        c = {
          carried,
          from,
          label,
          x: m.clientX,
          y: m.clientY,
          over: null,
          zone: 'nest',
          keys: false
        };
        carry.now = c;
        document.documentElement.dataset.carrying = '';
        getSelection()?.removeAllRanges();
        (document.activeElement as HTMLElement | null)?.blur?.();
      }
      m.preventDefault();
      const live = carry.now;
      if (!live) return;
      live.x = m.clientX;
      live.y = m.clientY;
      Object.assign(live, under(live, m.clientX, m.clientY));
      // Near the top or foot of the screen, the screen moves under the pointer.
      const main = document.querySelector('main');
      if (main) {
        const r = main.getBoundingClientRect();
        if (m.clientY < r.top + 56) main.scrollBy(0, -14);
        else if (m.clientY > r.bottom - 56) main.scrollBy(0, 14);
      }
    }
    function done(cancelled: boolean) {
      pressed = false;
      removeEventListener('pointermove', move);
      removeEventListener('pointerup', up);
      removeEventListener('pointercancel', cancel);
      removeEventListener('keydown', key, true);
      if (!c) return;
      // The click that ends a carry is not a click on what was under it.
      const eat = (ev: Event) => {
        ev.stopPropagation();
        ev.preventDefault();
      };
      addEventListener('click', eat, { capture: true, once: true });
      setTimeout(() => removeEventListener('click', eat, true), 0);
      const live = carry.now;
      end();
      if (!cancelled && live?.over) rules?.drop({ ...live, over: live.over });
    }
    const up = () => done(false);
    const cancel = () => done(true);
    const key = (k: KeyboardEvent) => {
      if (k.key !== 'Escape' || !c) return;
      k.stopPropagation();
      done(true);
    };
    addEventListener('pointermove', move, { passive: false });
    addEventListener('pointerup', up);
    addEventListener('pointercancel', cancel);
    addEventListener('keydown', key, true);
  }
  node.addEventListener('pointerdown', down);
  return { destroy: () => node.removeEventListener('pointerdown', down) };
}

/**
 * The keyboard's carry: pick the thing up, choose a bucket with the arrow keys, Enter or Space
 * to drop, Escape to put it back. Each step is said aloud.
 */
export function pickUp(node: HTMLElement, what: What) {
  if (!rules || carry.now) return;
  const c: Carry = { ...what(), x: 0, y: 0, over: null, zone: 'nest', keys: true };
  const targets = rules.targets(c);
  if (!targets.length) return void (carry.said = 'There is no other bucket to move it to.');
  let at = 0;
  const show = () => {
    const live = carry.now;
    if (!live) return;
    live.over = targets[at];
    card(targets[at])?.scrollIntoView({ block: 'nearest' });
    carry.said = `${rules!.name(targets[at])}, bucket ${at + 1} of ${targets.length}.`;
  };
  carry.now = c;
  show();
  carry.said = `Picked up ${c.label}. Arrow keys choose a bucket: ${rules.name(targets[0])}, 1 of ${targets.length}. Enter drops it, Escape puts it back.`;

  const key = (k: KeyboardEvent) => {
    const step =
      k.key === 'ArrowRight' || k.key === 'ArrowDown'
        ? 1
        : k.key === 'ArrowLeft' || k.key === 'ArrowUp'
          ? -1
          : 0;
    if (!step && !['Enter', ' ', 'Escape', 'Tab'].includes(k.key)) return;
    k.preventDefault();
    k.stopPropagation();
    if (step) {
      at = (at + step + targets.length) % targets.length;
      return show();
    }
    const live = carry.now;
    end();
    if ((k.key === 'Enter' || k.key === ' ') && live?.over) {
      rules?.drop({ ...live, over: live.over });
    } else {
      carry.said = `${c.label} stays where it was.`;
      if (node.isConnected) node.focus();
    }
  };
  addEventListener('keydown', key, true);
  stopKeys = () => removeEventListener('keydown', key, true);
}
