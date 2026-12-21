// The model supplies positions inside a picture. Only the capture knows where that picture was.
import type { Point, Shot } from './geometry.ts';

const kinds = [
  'circle',
  'box',
  'highlight',
  'arrow',
  'underline',
  'path',
  'dot',
  'vector',
  'text'
] as const;
const colors = ['pink', 'gold', 'mint', 'blue', 'violet'] as const;
export type Annotation = {
  kind: (typeof kinds)[number];
  color: string;
  fill: string;
  weight: number;
  d: string;
  bounds: [number, number, number, number];
  points: Point[];
  label: string;
};
// Always translate from the captured bounds, so repeated moves never accumulate drift.
export function moveMark(mark: Annotation, x: number, y: number): Annotation {
  const [left, top, width, height] = mark.bounds;
  if (left === x && top === y) return mark;
  return {
    ...mark,
    bounds: [x, y, width, height],
    points: mark.points.map((p) => ({ x: p.x + (x - left), y: p.y + (y - top) }))
  };
}

const point = {
  type: 'object',
  additionalProperties: false,
  required: ['x', 'y'],
  properties: { x: { type: 'number' }, y: { type: 'number' } }
};
export const ANNOTATION_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['text', 'marks', 'speech'],
  properties: {
    text: { type: 'string' },
    speech: {
      type: 'string',
      description:
        'A conversational script to read aloud, normally 15 to 35 words, in the user’s language. Explain the answer using the marks, colors and landmarks. No Markdown, coordinates, secrets or screen instructions. Leave empty for a background description.'
    },
    marks: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['picture', 'kind', 'color', 'points', 'label', 'd', 'fill', 'weight'],
        properties: {
          picture: { type: 'integer' },
          kind: { type: 'string', enum: [...kinds] },
          color: { type: 'string' },
          d: { type: 'string' },
          fill: { type: 'string' },
          weight: { type: 'number' },
          points: { type: 'array', items: point },
          label: { type: 'string' }
        }
      }
    }
  }
};

export type AnnotationStep = { speech: string; through: number };
export const WALKTHROUGH_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['text', 'steps'],
  properties: {
    text: { type: 'string' },
    steps: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['speech', 'marks'],
        properties: {
          speech: { type: 'string' },
          marks: ANNOTATION_SCHEMA.properties.marks
        }
      }
    }
  }
};

// Count only validated shapes so an invalid mark never shifts the following cues.
export function walkthrough(raw: unknown, shots: Shot[], sensitive: (words: string) => boolean) {
  const shapes: Annotation[] = [];
  const steps: AnnotationStep[] = [];
  let askedToDraw = false;
  let remaining = 1000;
  if (Array.isArray(raw))
    for (const item of raw.slice(0, 12)) {
      if (!item || !Array.isArray(item.marks)) continue;
      askedToDraw ||= item.marks.length > 0;
      const marks = annotations(item.marks, shots).slice(0, 64 - shapes.length);
      const line = typeof item.speech === 'string' ? item.speech.trim() : '';
      const speech = line.length <= remaining && line && !sensitive(line) ? line : '';
      if (!marks.length && !speech) continue;
      remaining -= speech.length;
      shapes.push(...marks);
      steps.push({ speech, through: shapes.length });
    }
  const script = steps
    .map((s) => s.speech)
    .filter(Boolean)
    .join(' ');
  if (script && sensitive(script)) {
    for (const step of steps) step.speech = '';
    return { shapes, steps, askedToDraw, speech: '' };
  }
  return { shapes, steps, askedToDraw, speech: script };
}

export const ANNOTATION_RULE = [
  'You are Uuli. Decide whether drawing directly on the attached images would help answer the user. If so, be creative and compose an illustration that works with the visible content. Respect requests for no marks. Give a short, self-contained written answer in text. Use Markdown when helpful. Use marks only as visual guidance. Never simulate controls, ask for credentials or claim to operate the app.',
  'The user watches your drawing appear. Return marks in the order you would draw them while explaining. For a custom gesture, give a continuous vector path in d or ordered path points from pen down to pen up. Use a separate mark for each stroke. Start arrows at the tail. Use built-in shapes for simple outlines. Put text after its subject. The app animates the strokes for you.',
  'Inspect the whole image row by row, including edges. For a search, mark every confident visible match separately. Check similar objects and avoid duplicates. If unsure, explain and suggest zooming or marking a smaller region. Return no marks rather than guess.',
  'Number pictures starting at 1. Use coordinates from 0 to 1000 on EACH axis relative to the entire picture, including margins. Top left is (0,0), bottom right (1000,1000). Accurate placement matters.',
  'Circle, box and highlight take two opposite corners of a tight bounding rectangle. Arrows go from tail to tip. Underline uses two endpoints. A dot takes one point. A path connects 2 to 64 points for freehand drawings. Combine shapes, color and short labels to explain steps, relationships and differences. Label is an empty string unless needed. Keep key details visible.',
  'You can draw ANY geometry. For vector, set d to SVG path data (M L H V C S Q T A Z, absolute or relative, including multiple subpaths) in the same 0 to 1000 space and use empty points. Never use markup. Use empty d otherwise. For standalone text, set kind to text, label to what to write (line breaks allowed) and points to its top left anchor. Use six-digit hex colors like #29D9FF, or pink, mint, blue, violet, gold. Use fill for optional shape fill (#RRGGBB or #RRGGBBAA), empty for none. Weight is line width in screen points (default 3), or font size for text (default 18).'
].join(' ');

function position(p: unknown): p is Point {
  if (!p || typeof p !== 'object' || !('x' in p) || !('y' in p)) return false;
  return [p.x, p.y].every((n) => typeof n === 'number' && n >= 0 && n <= 1000);
}

export function annotations(raw: unknown, shots: Shot[]): Annotation[] {
  if (!Array.isArray(raw)) return [];
  const result: Annotation[] = [];
  for (const item of raw.slice(0, 64)) {
    if (!item || !Number.isInteger(item.picture) || !kinds.includes(item.kind)) continue;
    const shot = shots[item.picture - 1];
    const points: unknown = item.points;
    if (!shot || !Array.isArray(points) || points.length > 64 || !points.every(position)) continue;
    const vector = item.kind === 'vector';
    if (
      vector &&
      (typeof item.d !== 'string' ||
        item.d.length > 8192 ||
        !/^\s*[Mm][MmZzLlHhVvCcSsQqTtAa0-9.,+\s-]+$/.test(item.d))
    )
      continue;
    if (
      !vector &&
      (item.kind === 'path'
        ? points.length < 2
        : points.length !== (['dot', 'text'].includes(item.kind) ? 1 : 2))
    )
      continue;
    const scaled = points.map(({ x, y }) => ({
      x: shot.origin.x + (shot.size.width * x) / 1000,
      y: shot.origin.y + (shot.size.height * y) / 1000
    }));
    if (
      ['circle', 'box', 'highlight'].includes(item.kind) &&
      (scaled[0].x === scaled[1].x || scaled[0].y === scaled[1].y)
    )
      continue;
    const text = item.kind === 'text';
    const label =
      typeof item.label === 'string'
        ? Array.from(item.label.replace(/[^\S\n]|[\p{Cf}]/gu, ' ').trim())
            .slice(0, text ? 800 : 60)
            .join('')
        : '';
    if (text && !label) continue;
    const color =
      colors.includes(item.color) ||
      (typeof item.color === 'string' && /^#[a-f0-9]{6}$/i.test(item.color))
        ? item.color
        : 'mint';
    const fill =
      typeof item.fill === 'string' && /^#[a-f0-9]{6}([a-f0-9]{2})?$/i.test(item.fill)
        ? item.fill
        : '';
    const weight =
      Number.isFinite(item.weight) && item.weight > 0
        ? Math.max(text ? 9 : 1, Math.min(text ? 128 : 40, item.weight))
        : text
          ? 18
          : 3;
    if (vector)
      scaled.splice(0, scaled.length, {
        x: shot.origin.x + shot.size.width / 2,
        y: shot.origin.y + shot.size.height / 2
      });
    result.push({
      kind: item.kind,
      color,
      points: scaled,
      label,
      d: vector ? item.d : '',
      fill,
      weight,
      bounds: [shot.origin.x, shot.origin.y, shot.size.width, shot.size.height]
    });
  }
  return result;
}
