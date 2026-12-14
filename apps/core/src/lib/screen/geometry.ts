// Where a picture of the screen sits on the screen, so a place in the picture can be turned back
// into a place on the screen (for a click, later). Points are the screen's own units, from the top
// left of the main screen, y going down; a picture has more pixels than points on a Retina screen,
// and fewer once it is made smaller to send.
// docs/decisions/2026-12-11_the-pill-sees-the-window-when-you-ask.md

export interface Point {
  x: number;
  y: number;
}

export interface Size {
  width: number;
  height: number;
}

export type Box = Point & Size;

/** One picture: what it is of, where its top left is on the screen, and its sizes. */
export interface Shot {
  kind: 'window' | 'region';
  /** The top left of the window or region, in points. */
  origin: Point;
  /** Its size on the screen, in points. */
  size: Size;
  /** The picture as taken, in pixels: what the boxes of its lines are measured in. */
  pixels: Size;
  /** The picture as sent, in pixels: what the AI sees. Absent until it is made ready. */
  sent?: Size;
}

/** Pixels per point across and down, for the picture as taken or as sent. */
export function scaleOf(shot: Shot, of: 'taken' | 'sent' = 'taken'): Point {
  const px = of === 'sent' ? (shot.sent ?? shot.pixels) : shot.pixels;
  return { x: px.width / shot.size.width, y: px.height / shot.size.height };
}

/** A place in the picture, as a place on the screen. */
export function toScreen(shot: Shot, at: Point, of: 'taken' | 'sent' = 'taken'): Point {
  const scale = scaleOf(shot, of);
  return { x: shot.origin.x + at.x / scale.x, y: shot.origin.y + at.y / scale.y };
}

/** A box in the picture, as a box on the screen. */
export function boxToScreen(shot: Shot, box: Box, of: 'taken' | 'sent' = 'taken'): Box {
  const scale = scaleOf(shot, of);
  return {
    ...toScreen(shot, box, of),
    width: box.width / scale.x,
    height: box.height / scale.y
  };
}

/** The middle of a box in the picture, on the screen: where a click on it would land. */
export function centreOnScreen(shot: Shot, box: Box, of: 'taken' | 'sent' = 'taken'): Point {
  return toScreen(shot, { x: box.x + box.width / 2, y: box.y + box.height / 2 }, of);
}

/** A place on the screen, as a place in the picture; null when it is outside it. */
export function toPicture(shot: Shot, at: Point, of: 'taken' | 'sent' = 'taken'): Point | null {
  const x = at.x - shot.origin.x;
  const y = at.y - shot.origin.y;
  if (x < 0 || y < 0 || x > shot.size.width || y > shot.size.height) return null;
  const scale = scaleOf(shot, of);
  return { x: x * scale.x, y: y * scale.y };
}

export type Strokes = [number, number][][];

/** The stage reports global points. Keep only marks inside the captured window.
 * Lift the pen at each boundary so leaving and re-entering never draws a chord. */
export function pictureStrokes(shot: Shot, marks: unknown): Strokes {
  const paths: Strokes = [];
  if (!Array.isArray(marks)) return paths;
  for (const path of marks.slice(0, 32)) {
    if (!Array.isArray(path)) continue;
    let segment: Strokes[number] | undefined;
    for (const point of path.slice(0, 1024)) {
      const p =
        Array.isArray(point) && point.length === 2 && point.every(Number.isFinite)
          ? toPicture(shot, { x: point[0], y: point[1] })
          : null;
      if (!p) {
        segment = undefined;
        continue;
      }
      if (!segment) paths.push((segment = []));
      segment.push([p.x, p.y]);
    }
  }
  return paths;
}
