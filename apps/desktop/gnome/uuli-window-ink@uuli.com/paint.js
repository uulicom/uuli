// Draw only plain geometry and plain labels. Never parse provider markup.
const palette = {
  pink: '#ff4f97',
  mint: '#58f2bc',
  gold: '#ffce44',
  blue: '#68b4ff',
  violet: '#c898ff'
};
function color(ctx, value, alpha = 1) {
  const hex = palette[value] ?? value;
  if (typeof hex !== 'string' || !/^#[a-f0-9]{6}$/i.test(hex))
    return ctx.setSourceRGBA(1, 0.7, 0, alpha);
  const n = parseInt(hex.slice(1), 16);
  ctx.setSourceRGBA((n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255, alpha);
}
export function paintInk(ctx, paths) {
  for (const width of [7, 4]) {
    ctx.setSourceRGBA(...(width === 7 ? [1, 1, 1, 0.95] : [0.93, 0.07, 0.23, 1]));
    ctx.setLineWidth(width);
    ctx.setLineCap(1);
    ctx.setLineJoin(1);
    for (const path of paths) {
      ctx.moveTo(...path[0]);
      for (const p of path) ctx.lineTo(...p);
      ctx.stroke();
    }
  }
}

function answer(ctx, shape) {
  const points = shape?.points;
  if (
    !Array.isArray(points) ||
    !points.length ||
    points.length > 64 ||
    points.some((p) => !Number.isFinite(p?.x) || !Number.isFinite(p?.y))
  )
    return;
  const { x, y } = points[0];
  const { x: a, y: b } = points.at(-1);
  const weight = Number.isFinite(shape.weight) ? Math.max(1, Math.min(40, shape.weight)) : 3;
  ctx.setLineWidth(weight);
  ctx.setLineCap(1);
  ctx.setLineJoin(1);
  color(ctx, shape.color);
  switch (shape.kind) {
    case 'text':
      break;
    case 'box':
    case 'highlight':
      ctx.rectangle(x, y, a - x, b - y);
      if (shape.kind === 'highlight') {
        color(ctx, shape.color, 0.25);
        ctx.fillPreserve();
        color(ctx, shape.color);
      }
      break;
    case 'dot':
      ctx.arc(x, y, weight * 1.7, 0, Math.PI * 2);
      ctx.fill();
      break;
    case 'circle':
      if (a === x || b === y) return;
      ctx.save();
      ctx.translate((x + a) / 2, (y + b) / 2);
      ctx.scale(Math.abs(a - x) / 2, Math.abs(b - y) / 2);
      ctx.arc(0, 0, 1, 0, Math.PI * 2);
      ctx.restore();
      break;
    case 'arrow':
    case 'path':
    case 'underline':
      ctx.moveTo(x, y);
      for (const p of points.slice(1)) ctx.lineTo(p.x, p.y);
      if (shape.kind === 'arrow') {
        const angle = Math.atan2(b - y, a - x);
        for (const delta of [-0.5, 0.5]) {
          ctx.moveTo(a, b);
          ctx.lineTo(a - 14 * Math.cos(angle + delta), b - 14 * Math.sin(angle + delta));
        }
      }
      break;
    default:
      return;
  }
  ctx.stroke();
  if (typeof shape.label === 'string' && shape.label.length) {
    ctx.setFontSize(shape.kind === 'text' ? weight : 16);
    ctx.moveTo(x, y + 16);
    ctx.showText(shape.label.slice(0, 160));
  }
}

export function paintAnswer(ctx, row, windows) {
  const { target, shapes, width, height } = row;
  ctx.save();
  ctx.rectangle(target.x, target.y, target.width, target.height);
  ctx.clip();
  if (row.visible) {
    for (const r of row.visible) ctx.rectangle(r.x, r.y, r.width, r.height);
    ctx.clip();
  }
  // Hide the portion now covered by each window in front of this one.
  for (const front of windows) {
    if (front === target) break;
    ctx.setFillRule(1);
    ctx.rectangle(target.x, target.y, target.width, target.height);
    ctx.rectangle(front.x, front.y, front.width, front.height);
    ctx.clip();
  }
  ctx.translate(target.actor.x, target.actor.y);
  ctx.scale(target.actor.width / width, target.actor.height / height);
  for (const shape of shapes) answer(ctx, shape);
  ctx.restore();
}
