import { moveMark, type Annotation } from '#lib/screen/annotations.ts';
const palette: Record<string, string> = {
  pink: 'DeepPink',
  gold: 'Gold',
  mint: 'SpringGreen',
  blue: 'DodgerBlue',
  violet: 'MediumPurple'
};

export function paint(
  ctx: CanvasRenderingContext2D,
  picture: { width: number; height: number },
  annotations: Annotation[]
) {
  for (const m of annotations) {
    ctx.save();
    const [a, b] = m.points;
    const color = palette[m.color] ?? m.color;
    ctx.lineWidth = m.weight;
    ctx.strokeStyle = color;
    ctx.fillStyle = m.fill || color;
    ctx.beginPath();
    if (m.kind === 'vector') {
      ctx.scale(picture.width / 1000, picture.height / 1000);
      const path = new Path2D(m.d);
      if (m.fill) ctx.fill(path);
      ctx.stroke(path);
    } else if (m.kind === 'dot' || m.kind === 'circle') {
      if (m.kind === 'dot') ctx.arc(a.x, a.y, m.weight * 2, 0, 2 * Math.PI);
      else
        ctx.ellipse(
          (a.x + b.x) / 2,
          (a.y + b.y) / 2,
          Math.abs(a.x - b.x) / 2,
          Math.abs(a.y - b.y) / 2,
          0,
          0,
          2 * Math.PI
        );
    } else if (m.kind === 'box' || m.kind === 'highlight') {
      ctx.rect(a.x, a.y, b.x - a.x, b.y - a.y);
    } else if (m.kind !== 'text') {
      ctx.moveTo(a.x, a.y);
      for (const p of m.points.slice(1)) ctx.lineTo(p.x, p.y);
      if (m.kind === 'arrow') {
        const angle = Math.atan2(b.y - a.y, b.x - a.x);
        for (const offset of [-0.5, 0.5]) {
          ctx.moveTo(b.x, b.y);
          ctx.lineTo(b.x - 14 * Math.cos(angle + offset), b.y - 14 * Math.sin(angle + offset));
        }
      }
    }
    if (m.kind === 'highlight' && !m.fill) ctx.globalAlpha = 0.3;
    if (m.fill || m.kind === 'dot' || m.kind === 'highlight') ctx.fill();
    ctx.globalAlpha = 1;
    ctx.stroke();
    if (m.label) {
      const size = m.kind === 'text' ? m.weight : 16;
      ctx.font = '600 ' + size + 'px sans-serif';
      ctx.textBaseline = 'top';
      ctx.fillStyle = color;
      ctx.strokeStyle = 'black';
      ctx.lineWidth = 3;
      m.label.split('\n').forEach((line, i) => {
        const y = Math.max(0, a.y - (m.kind === 'text' ? 0 : size + 5)) + i * size * 1.2;
        ctx.strokeText(line, a.x, y);
        ctx.fillText(line, a.x, y);
      });
    }
    ctx.restore();
  }
}
export function forWindow(annotations: Annotation[], index: number) {
  return annotations.filter((m) => m.bounds[0] === index * 2048).map((m) => moveMark(m, 0, 0));
}
export function raster({ width, height }: { width: number; height: number }, marks: Annotation[]) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  paint(ctx, canvas, marks);
  const pixels = ctx.getImageData(0, 0, width, height).data;
  let data = '';
  for (let i = 0; i < pixels.length; i += 16384)
    data += String.fromCharCode(...pixels.subarray(i, i + 16384));
  return { width, height, rgba: btoa(data) };
}
