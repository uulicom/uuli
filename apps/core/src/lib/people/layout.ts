import type { Person } from './types.ts';
import { CIRCLE_BAND, circleOf } from './words.ts';

/**
 * Where each person sits around the owner. The owner is the middle; a person
 * sits nearer the more photos they are in, and a relationship moves them along
 * their own spoke: home and family in, friends where they were, the wider world out.
 *
 * The angle belongs to the person's place in the list (a sunflower's turn per
 * person), so saying who someone is never sends anyone else across the sky:
 * faces only glide in or out. Everything here is arithmetic on the input; the
 * same people in the same box always land in the same places.
 */
export interface Spot {
  x: number;
  y: number;
  /** The face's radius. */
  r: number;
  /** Which of the four bands this person's light is drawn in (0 to 3). */
  band: number;
}

const GOLDEN = Math.PI * (3 - Math.sqrt(5));
const START = -2.25;

const SHIFT = { home: -0.18, family: -0.09, friends: 0.03, wider: 0.14 } as const;

export function layout(
  people: Person[],
  width: number,
  height: number,
  /** The centre's diameter: nobody sits on the owner. */
  hub: number,
  labels: boolean
): Spot[] {
  const n = people.length;
  if (!n || width < 40 || height < 40) return people.map(() => ({ x: 0, y: 0, r: 0, band: 0 }));
  const cx = width / 2;
  const cy = height / 2;
  const most = Math.log(Math.max(2, ...people.map((p) => p.photos)) + 1);
  const crowd = n > 10 ? Math.pow(10 / n, 0.6) : 1;
  // The faces are the point: as large as the box lets ten of them be.
  const big = Math.max(34, Math.min(69, Math.min(width, height) * 0.1)) * crowd;
  const small = big * 0.46;
  const foot = labels ? 20 : 4;
  const a = width / 2 - big * 0.85;
  const b = (height - foot) / 2 - big * 0.85;
  const midY = cy - foot / 2 + 2;

  const spots: Spot[] = [];
  const homeX: number[] = [];
  const homeY: number[] = [];
  people.forEach((p, i) => {
    const strength = Math.log(p.photos + 1) / most;
    const r = small + (big - small) * Math.pow(strength, 1.3);
    const circle = circleOf(p.relationship);
    const rank = n > 1 ? i / (n - 1) : 0;
    let u = 0.4 + 0.6 * Math.pow(0.55 * rank + 0.45 * (1 - strength), 0.8);
    if (circle) u += SHIFT[circle];
    u = Math.max(0.3, Math.min(1, u));
    const theta = START + i * GOLDEN;
    const x = cx + Math.cos(theta) * u * a;
    const y = midY + Math.sin(theta) * u * b;
    const turn = (((theta % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2)) / (Math.PI * 2);
    homeX.push(x);
    homeY.push(y);
    spots.push({ x, y, r, band: circle ? CIRCLE_BAND[circle] : Math.min(3, Math.floor(turn * 4)) });
  });

  // Faces never overlap, never sit on the centre and never leave the box: a few rounds of nudging.
  const gap = labels ? 14 : 10;
  for (let round = 0; round < 140; round++) {
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const p = spots[i];
        const q = spots[j];
        let dx = q.x - p.x;
        let dy = q.y - p.y;
        let d = Math.hypot(dx, dy);
        // A name hangs under each face, so two faces one above the other need more room.
        const need = p.r + q.r + gap + (labels && d > 0.01 ? (14 * Math.abs(dy)) / d : 0);
        if (d >= need) continue;
        if (d < 0.01) {
          dx = Math.cos(i * 2.4);
          dy = Math.sin(i * 2.4);
          d = 1;
        }
        const push = (need - d) / 2;
        // The smaller face gives way more than the larger.
        const share = q.r / (p.r + q.r);
        p.x -= (dx / d) * push * 2 * (1 - share);
        p.y -= (dy / d) * push * 2 * (1 - share);
        q.x += (dx / d) * push * 2 * share;
        q.y += (dy / d) * push * 2 * share;
      }
    }
    for (let i = 0; i < n; i++) {
      const p = spots[i];
      p.x += (homeX[i] - p.x) * 0.05;
      p.y += (homeY[i] - p.y) * 0.05;
      const dx = p.x - cx;
      const dy = p.y - cy;
      const d = Math.hypot(dx, dy) || 1;
      const clear = hub / 2 + p.r + (labels ? 32 : 22);
      if (d < clear) {
        p.x = cx + (dx / d) * clear;
        p.y = cy + (dy / d) * clear;
      }
      p.x = Math.max(p.r + 4, Math.min(width - p.r - 4, p.x));
      p.y = Math.max(p.r + 4, Math.min(height - p.r - foot - 2, p.y));
    }
  }
  return spots;
}

/** A pair photographed together, by index into the people, with a weight from 0 to 1. */
export interface Link {
  a: number;
  b: number;
  weight: number;
}

export function links(people: Person[]): Link[] {
  const at = new Map(people.map((p, i) => [p.id, i]));
  const shared = new Map<string, { a: number; b: number; photos: number }>();
  people.forEach((p, i) => {
    for (const t of p.together) {
      const j = at.get(t.id);
      if (j === undefined || j === i) continue;
      const a = Math.min(i, j);
      const b = Math.max(i, j);
      const key = `${a}:${b}`;
      const now = shared.get(key);
      if (!now || t.photos > now.photos) shared.set(key, { a, b, photos: t.photos });
    }
  });
  const all = [...shared.values()];
  const most = Math.max(1, ...all.map((l) => l.photos));
  return all
    .sort((x, y) => y.photos - x.photos)
    .map((l) => ({ a: l.a, b: l.b, weight: Math.sqrt(l.photos / most) }));
}
