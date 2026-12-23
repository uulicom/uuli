import { MARK_HEIGHT, MARK_PATH, MARK_WIDTH } from '#lib/brand/mark.ts';

type Point = { x: number; y: number };

/** Trace the outside ink on radial lines. This skips the eye and the holes between strokes. */
function traceOutline() {
  const canvas = document.createElement('canvas');
  const scale = 3;
  canvas.width = Math.ceil(MARK_WIDTH * scale);
  canvas.height = Math.ceil(MARK_HEIGHT * scale);
  const ctx = canvas.getContext('2d')!;
  ctx.scale(scale, scale);
  ctx.fill(new Path2D(MARK_PATH));
  const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  const outline: (Point & { distance: number })[] = [];
  const radius = Math.hypot(MARK_WIDTH, MARK_HEIGHT) / 2;
  for (let ray = 0; ray < 360; ray++) {
    const angle = (ray * Math.PI) / 180;
    const dx = Math.cos(angle),
      dy = Math.sin(angle);
    for (let r = radius; r > 0; r -= 0.35) {
      const x = r * dx,
        y = r * dy;
      const col = Math.floor((x + MARK_WIDTH / 2) * scale);
      const row = Math.floor((y + MARK_HEIGHT / 2) * scale);
      if (col < 0 || col >= canvas.width || row < 0 || row >= canvas.height) continue;
      if (pixels[(row * canvas.width + col) * 4 + 3] < 160) continue;
      const prev = outline.at(-1);
      outline.push({
        x,
        y,
        distance: prev ? prev.distance + Math.hypot(x - prev.x, y - prev.y) : 0
      });
      break;
    }
  }
  return outline;
}

let outline: ReturnType<typeof traceOutline>;

/** Space contacts by perimeter length, then rotate the set to face the cards with the least bend. */
function contacts(cards: Point[], cx: number, cy: number): Point[] {
  if (!cards.length) return [];
  outline ??= traceOutline();
  const first = outline[0],
    last = outline[outline.length - 1];
  const perimeter = last.distance + Math.hypot(first.x - last.x, first.y - last.y);
  const spacing = perimeter / cards.length;
  const directions = cards
    .map(({ x, y }, i) => ({ i, angle: Math.atan2(y - cy, x - cx) }))
    .sort((a, b) => a.angle - b.angle);
  let best: Point[] = [];
  let lowest = Infinity;
  for (const [index, start] of outline.entries()) {
    const candidate: Point[] = [];
    let cost = 0;
    let j = index;
    for (const [slot, { i, angle }] of directions.entries()) {
      const distance = (start.distance + slot * spacing) % perimeter;
      if (outline[j].distance > distance) j = 0;
      while (j + 1 < outline.length && outline[j + 1].distance < distance) j++;
      const next = outline[j + 1] ?? first;
      const nextDistance = outline[j + 1]?.distance ?? perimeter;
      const point = distance - outline[j].distance < nextDistance - distance ? outline[j] : next;
      candidate[i] = point;
      cost += 1 - Math.cos(angle - Math.atan2(point.y, point.x));
    }
    if (cost < lowest) {
      best = candidate;
      lowest = cost;
    }
  }
  return best;
}

/** Two arcs leave a clear sightline from the mark to each card. A narrow window stacks the arcs. */
export function profileOrbit(count: number, measured: number, capacity = count, compact = false) {
  // WebKitGTK can report zero behind the splash. Until two cards can share
  // the 16px gutter, use the initial layout. A negative card width makes
  // the dot count unbounded on a vertical wire.
  const width = Number.isFinite(measured) && measured > 16 ? measured : 800;
  const narrow = width < 620;
  const half = Math.ceil(count / 2);
  const rows = Math.ceil(capacity / (narrow ? 4 : 2));
  const height =
    count === 0 ? 238 : narrow ? 222 + rows * 270 : Math.max(225, rows * (compact ? 94 : 107) + 15);
  const card = Math.min(narrow ? 204 : 220, narrow ? (width - 16) / 2 : width * 0.265);
  const mark = Math.min(132, width * 0.25 + (narrow ? 32 : 0));
  const cx = width / 2;
  const cy = height / 2;
  const cards = Array.from({ length: count }, (_, i) => {
    const first = i < half;
    const size = first ? half : count - half;
    const slot = first ? i : i - half;
    const across = first ? -1 : 1;
    let x: number;
    let y: number;
    if (narrow) {
      const row = Math.floor(slot / 2);
      const single = slot === size - 1 && size % 2 === 1;
      x = single ? cx : slot % 2 ? width - card / 2 - 3 : card / 2 + 3;
      y = first ? 70 + row * 135 : height - 70 - (Math.ceil(size / 2) - row - 1) * 135;
    } else {
      const t =
        size === 1 ? 0 : ((2 * slot) / (size - 1) - 1) * (1 - (compact ? 101 : 112) / height);
      x = cx + across * (cx - card / 2 - 9) * Math.sqrt(1 - t * t * 0.55);
      y = cy + t * cy;
    }
    return { x, y };
  });
  cards.sort((a, b) => a.y - b.y || a.x - b.x);
  const endpoints = contacts(cards, cx, cy);
  const nodes = cards.map(({ x, y }, i) => {
    const sx = cx + (endpoints[i].x * mark) / MARK_WIDTH;
    const sy = cy + (endpoints[i].y * mark) / MARK_WIDTH;
    const dx = x - sx;
    const dy = y - sy;
    const length = Math.hypot(dx, dy) || 1;
    // The card covers the end of the trail. Size the dots along the part that shows.
    const covered = Math.min(card / (2 * Math.abs(dx / length)), 45 / Math.abs(dy / length));
    const reach = Math.max(0, length - covered);
    const count = Math.max(1, Math.floor(reach / 12));
    const dots = Array.from({ length: count }, (_, j) => {
      const t = (j + 0.5) / count;
      return {
        x: sx + dx * (reach / length) * t,
        y: sy + dy * (reach / length) * t,
        r: 1.5 + 2.5 * t
      };
    });
    return {
      x,
      y,
      sx,
      sy,
      originColor: gradientColor(endpoints[i].x / MARK_WIDTH + 0.5),
      dots
    };
  });
  return { width, height, card, mark, nodes };
}

/** Each folder keeps its wire colour across searches and pages. */
export function wireColor(index: number, count: number) {
  const position = count > 6 ? (index * 0.618034) % 1 : count === 1 ? 1 / 3 : index / (count - 1);
  return gradientColor(position);
}

function gradientColor(position: number) {
  const band = Math.max(0, Math.min(1, position)) * 3;
  const lo = Math.floor(band);
  return `color-mix(in srgb, var(--color-band-${lo + 1}) ${(1 - (band - lo)) * 100}%, var(--color-band-${Math.min(lo + 2, 4)}))`;
}
