// The pill's page and the desktop shell (apps/desktop/src-tauri/src/pill.rs). The page asks the
// shell to size, drag, mark and hand the keys back; the shell tells the page what is in front, where
// the pointer is and where the pill sits, by calling `window.__uuliPill`. In a browser, with no
// shell, every ask answers nothing and the page stays open, so it can still be looked at.
import type { Box, Strokes } from '#lib/screen/geometry.ts';

/** The app in front. `own` is Uuli itself: there is no other app to ask about. */
export interface Front {
  pid?: number;
  app: string;
  bundle: string;
  own: boolean;
}

/** What the shell saw in the app in front when the user asked. */
export interface Seen {
  pid?: number;
  app?: string;
  bundle?: string;
}

export type Edge = 'top' | 'right' | 'bottom' | 'left';

/** Where the idle centre sits in the expanded panel. Match pill/place.rs,
 * including the six-point screen margin when a wide bar reaches a corner. */
export function idleCentre(
  edge: Edge,
  slot: number,
  width: number,
  height: number,
  screen: Pick<Screen, 'availWidth' | 'availHeight'>
) {
  const inset = 25; // Half the folded 50-point window, including shadow space.
  const gap = 6;
  // A webview may only expose its own bounds during a resize. A screen that
  // cannot fit the panel tells us nothing about clamping at the corners.
  const fits = screen.availWidth >= width + 2 * gap && screen.availHeight >= height + 2 * gap;
  if (edge === 'left' || edge === 'right') {
    const down = (screen.availHeight * (slot + 1)) / 6;
    return {
      x: edge === 'left' ? inset : width - inset,
      y: fits ? Math.max(inset, height + gap - (screen.availHeight - down)) : inset
    };
  }
  const across = (screen.availWidth * (2 * slot + 1)) / 10;
  return {
    x: fits
      ? Math.min(across - gap, Math.max(width / 2, width + gap - (screen.availWidth - across)))
      : width / 2,
    y: edge === 'bottom' ? height - inset : inset
  };
}

/** A region the user marked, in points from the main screen's top left. */
export type Region = Box & { display: number; marks: Strokes };

/** What the shell calls on the page. */
export interface PillHooks {
  front(front: Front | null): void;
  hover(over: boolean): void;
  anchor(edge: Edge, slot: number): void;
  region(region: Region | null): void;
  open(): void;
  pressure(level: 'normal' | 'warning' | 'critical'): void;
  voice(mode: 'agent' | 'dictation', down: boolean, target: Front | null, id: number): void;
  cancel(ticket: number): void;
  interruptHold(id: number): void;
  cancelChanged(binding: string): void;
  ink(visible: boolean): void;
  drawn(marks: import('#lib/screen/geometry.ts').Strokes | null): void;
  hide(): void;
  dragging(active: boolean): void;
  /** A press landed somewhere else: the person went back to their work. */
  away(): void;
}

interface Bridge {
  invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
}

function bridge(): Bridge | undefined {
  return (globalThis as { __TAURI_INTERNALS__?: Bridge }).__TAURI_INTERNALS__;
}

/** True when the page runs in the shell's pill window. */
export const inShell = (): boolean => !!bridge();

/** Asks the shell; null when there is no shell or it refuses. */
export async function shell<T = unknown>(
  command: string,
  args?: Record<string, unknown>
): Promise<T | null> {
  const b = bridge();
  if (!b) return null;
  try {
    return (await b.invoke(command, args)) as T;
  } catch (e) {
    console.error(`The shell refused ${command}`, e);
    return null;
  }
}

type PillSettings = {
  edge: Edge;
  slot: number;
  front: Front | null;
  displays?: number;
  speakReplies?: boolean;
  cancel?: string;
};

// The webview can mount before the native panel has finished initializing.
export function onPillReady(apply: (settings: PillSettings) => void) {
  let closed = false;
  let retry: ReturnType<typeof setTimeout> | undefined;
  async function read(attempt: number) {
    const settings = await shell<PillSettings>('pill_ready');
    if (closed) return;
    if (settings) apply(settings);
    else if (attempt < 10) retry = setTimeout(() => void read(attempt + 1), 100);
  }
  if (inShell()) void read(1);
  return () => {
    closed = true;
    clearTimeout(retry);
  };
}

/** Lets the shell call the page. Returns the undo. */
export function listen(hooks: PillHooks): () => void {
  const w = globalThis as { __uuliPill?: PillHooks };
  w.__uuliPill = hooks;
  return () => {
    if (w.__uuliPill === hooks) delete w.__uuliPill;
  };
}

/** How far the pointer moves with the button down before a press becomes a drag. */
export const DRAG_AFTER = 5;

/** Whether a press that moved this far is a drag. */
export function isDrag(from: { x: number; y: number }, to: { x: number; y: number }): boolean {
  return Math.hypot(to.x - from.x, to.y - from.y) >= DRAG_AFTER;
}

/**
 * Whether the pill stays open with the pointer away: something of the user's is in it that they
 * have not dealt with yet. An empty pill closes, and so does one whose answer is `settled`: put
 * in, copied, or left behind by a press somewhere else.
 */
export function staysOpen(s: {
  typing: boolean;
  text: string;
  busy: boolean;
  listening: boolean;
  result: boolean;
  note: boolean;
  looks: number;
  asking: boolean;
  settled: boolean;
}): boolean {
  return (
    s.typing ||
    s.text.trim() !== '' ||
    s.busy ||
    s.listening ||
    ((s.result || s.note) && !s.settled) ||
    s.looks > 0 ||
    s.asking
  );
}
