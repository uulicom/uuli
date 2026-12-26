// Windows are in front-to-back order. Never let a blocked window turn into a
// hole through which a stroke can select a different app behind it.
export function splitInk(windows, strokes) {
  const hits = new Map();
  if (windows.length > 128 || strokes.length > 32) throw Error('Too many windows or strokes');
  for (const stroke of strokes) {
    if (stroke.length > 1024) throw Error('Stroke too long');
    let previous = null;
    let last = null;
    for (const point of stroke) {
      const [x, y] = previous ?? point;
      const dx = point[0] - x;
      const dy = point[1] - y;
      previous = point;
      const cuts = [0, 1];
      for (const w of windows) {
        if (dx) cuts.push((w.x - x) / dx, (w.x + w.width - x) / dx);
        if (dy) cuts.push((w.y - y) / dy, (w.y + w.height - y) / dy);
      }
      const steps = [...new Set(cuts.filter((t) => t >= 0 && t <= 1))].sort((a, b) => a - b);
      for (let i = 1; i < steps.length; i++) {
        const lo = steps[i - 1],
          hi = steps[i],
          mid = (lo + hi) / 2;
        const a = x + dx * mid,
          b = y + dy * mid;
        const target = windows.find(
          (w) => a >= w.x && b >= w.y && a < w.x + w.width && b < w.y + w.height
        );
        if (!target) {
          last = null;
          continue;
        }
        if (target.blocked) throw Error('Protected window');
        if (!hits.has(target)) hits.set(target, []);
        if (hits.size > 6) throw Error('Mark up to six windows');
        const paths = hits.get(target);
        if (target !== last) paths.push([[x + lo * dx, y + lo * dy]]);
        if (dx || dy) paths.at(-1).push([x + hi * dx, y + hi * dy]);
        last = target;
      }
    }
  }
  if (!hits.size) throw Error('Mark a window');
  return hits;
}

// Only compositor-confirmed focus can nominate the target. An obscured app
// behind an ineligible focused window is never an acceptable substitute.
export function foreground(windows, focus) {
  const original = windows.find((w) => w.actor === focus);
  if (!original || original.blocked) throw Error('No eligible foreground');
  return original;
}

export function unchangedFront(original, windows, focus, pid) {
  const target = foreground(windows, original.actor);
  if (target.identity !== original.identity) throw Error('Foreground changed');
  const active = windows.find((w) => w.actor === focus);
  if (!active || (active !== target && !(active.owner === pid && active.hud)))
    throw Error('Focus changed');
  return target;
}

// Capture checks the entire stack to resolve strokes. By replay time a
// tooltip, background window or HUD can change without moving any target.
// Keep only exact, eligible target matches. Clip against today's stack.
export function replayStack(selected, windows) {
  const targets = new Map();
  for (const { target } of selected.values()) {
    const match = foreground(windows, target.actor);
    if (match.identity !== target.identity) throw Error('Drawing target changed');
    targets.set(target.actor, target);
  }
  return windows.map((w) => targets.get(w.actor) ?? w);
}

// Repaint when something covers or uncovers a mark, even after the reply.
export function stackChanged(before, after) {
  return (
    !before ||
    before.length !== after.length ||
    after.some((w, i) => w.actor !== before[i].actor || w.identity !== before[i].identity)
  );
}

// A screen is composed from visible app surfaces only. Never read the stage
// (notifications, lock screen, other monitors) or sample behind a blocker.
export function monitorTiles(screen, windows) {
  if (windows.length > 128 || screen.width < 16 || screen.height < 16)
    throw Error('Invalid screen');
  let remaining = [screen];
  const tiles = new Map();
  for (const w of windows) {
    const next = [];
    for (const r of remaining) {
      const x = Math.max(r.x, w.x),
        y = Math.max(r.y, w.y);
      const right = Math.min(r.x + r.width, w.x + w.width);
      const bottom = Math.min(r.y + r.height, w.y + w.height);
      if (right <= x || bottom <= y) {
        next.push(r);
        continue;
      }
      if (!w.blocked) {
        if (!tiles.has(w)) tiles.set(w, []);
        tiles.get(w).push({ x, y, width: right - x, height: bottom - y });
      }
      if (r.y < y) next.push({ ...r, height: y - r.y });
      if (bottom < r.y + r.height) next.push({ ...r, y: bottom, height: r.y + r.height - bottom });
      if (r.x < x) next.push({ x: r.x, y, width: x - r.x, height: bottom - y });
      if (right < r.x + r.width)
        next.push({ x: right, y, width: r.x + r.width - right, height: bottom - y });
    }
    remaining = next;
  }
  if (!tiles.size) throw Error('No visible apps');
  return tiles;
}
