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
export function walkthrough(raw: unknown, shots: Shot[]) {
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
      const speech = line.length <= remaining ? line : '';
      if (!marks.length && !speech) continue;
      remaining -= speech.length;
      shapes.push(...marks);
      steps.push({ speech, through: shapes.length });
    }
  const script = steps
    .map((s) => s.speech)
    .filter(Boolean)
    .join(' ');
  return { shapes, steps, askedToDraw, speech: script };
}

export const ANNOTATION_RULE = [
  'Draw only when helpful or requested. Respect requests for no marks. For searches, scan to the edges and mark every confident match once. Never guess. Keep details visible. Never simulate controls, request credentials or claim to operate the app.',
  'Choose the simplest drawing that answers well, from a single outline to a custom illustration. Layer marks in explanation order, one stroke per mark. Number pictures from 1. Use 0 to 1000 per axis across each full picture, from top left.',
  'Circle, box, highlight: two tight opposite corners. Arrow: tail then tip. Underline: two ends. Dot: one point. Path: 2 to 64 points. Text: top left point and label. Vector: SVG path data in d (M L H V C S Q T A Z, absolute or relative), no markup, empty points. Otherwise leave d empty.',
  'Use empty label and fill unless needed. Color: pink, mint, blue, violet, gold or #RRGGBB. Fill: #RRGGBB or #RRGGBBAA. Weight: stroke width (default 3) or text size (18).'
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
