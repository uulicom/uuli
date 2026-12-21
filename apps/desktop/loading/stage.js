// Both drawing modes use the same ink. A voice hold ends on key-up.
// A region waits for Done so a circle, arrow and dot can go together.
(() => {
  const spots = document.getElementById('spots');
  const tools = document.getElementById('tools');
  const undo = document.getElementById('undo');
  const apply = document.getElementById('apply');
  const ink = document.getElementById('ink');
  const brush = ink.getContext('2d');
  // A shortcut hold never resizes or clears the model's canvas.
  const pointers = document.getElementById('pointers');
  const pen = pointers.getContext('2d');
  let scene;
  let animation;
  function stopAnimation() {
    if (animation !== undefined) window.cancelAnimationFrame(animation);
    animation = undefined;
    scene = null;
  }

  // Let the model's order set the rhythm. Overlap strokes in larger drawings.
  function animate(frame, marks, previous = 0) {
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const gap = Math.min(310, 1800 / Math.max(1, marks.length - previous - 1));
    const strokes = marks.map((mark, i) => {
      const stroke = {
        mark,
        start: i < previous ? -1000 : (i - previous) * gap,
        duration: mark.kind === 'dot' ? 170 : 510
      };
      if (mark.kind === 'vector') {
        const curve = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        curve.setAttribute('d', mark.d);
        stroke.path = new Path2D(mark.d);
        stroke.length = curve.getTotalLength();
      }
      if (mark.kind === 'text') {
        stroke.letters = Array.from(new Intl.Segmenter().segment(mark.label), (s) => s.segment);
        stroke.duration = Math.min(800, 180 + stroke.letters.length * 21);
      }
      return stroke;
    });
    scene = { frame, strokes, elapsed: reduced ? Infinity : 0 };
    if (previous && !reduced) illustrate();
    if (reduced) return illustrate();
    let start;
    const end = Math.max(0, ...strokes.map((s) => s.start + s.duration));
    function draw(now) {
      start ??= now;
      scene.elapsed = now - start;
      illustrate();
      animation = scene.elapsed < end ? window.requestAnimationFrame(draw) : undefined;
    }
    animation = window.requestAnimationFrame(draw);
  }

  function trace(length, progress) {
    if (progress < 1 && length > 0 && Number.isFinite(length))
      brush.setLineDash([length * progress, length + 1]);
  }

  const colors = {
    pink: '#ff548e',
    gold: '#ffe14e',
    mint: '#31f0b6',
    blue: '#4fcfff',
    violet: '#be8aff'
  };
  // Canvas only. Labels are plain text and the stage passes all input through.
  function illustrate() {
    const { frame, strokes, elapsed } = scene;
    const ratio = window.devicePixelRatio || 1;
    const width = Math.round(innerWidth * ratio),
      height = Math.round(innerHeight * ratio);
    if (ink.width !== width || ink.height !== height) {
      ink.width = width;
      ink.height = height;
      ink.style.inlineSize = innerWidth + 'px';
      ink.style.blockSize = innerHeight + 'px';
    }
    brush.setTransform(ratio, 0, 0, ratio, 0, 0);
    brush.clearRect(0, 0, innerWidth, innerHeight);
    brush.lineJoin = brush.lineCap = 'round';
    const captions = [];
    for (const stroke of strokes) {
      const { mark, start, duration } = stroke;
      if (elapsed <= start) break;
      const t = Math.min(1, (elapsed - start) / duration);
      const progress = t * t * (3 - 2 * t);
      const fillOpacity = Math.max(0, (progress - 0.72) / 0.28);
      const points = mark.points.map((p) => [p.x - frame.x, p.y - frame.y]);
      const [[x, y], [u, v] = [x, y]] = points;
      const left = Math.min(x, u),
        top = Math.min(y, v),
        w = Math.abs(x - u),
        h = Math.abs(y - v);
      const color = colors[mark.color] || mark.color;
      brush.save();
      const [gx, gy, gw, gh] = mark.bounds;
      brush.beginPath();
      brush.rect(gx - frame.x, gy - frame.y, gw, gh);
      brush.clip();
      if (mark.kind === 'text') {
        brush.font = '600 ' + mark.weight + 'px system-ui';
        brush.textBaseline = 'top';
        brush.fillStyle = color;
        brush.strokeStyle = '#091422e0';
        brush.lineWidth = Math.max(3, mark.weight * 0.15);
        const visible = stroke.letters
          .slice(0, Math.ceil(progress * stroke.letters.length))
          .join('');
        visible.split('\n').forEach((line, i) => {
          const row = y + i * mark.weight * 1.25;
          brush.strokeText(line, x, row);
          brush.fillText(line, x, row);
        });
        brush.restore();
        continue;
      }
      if (mark.kind === 'vector') {
        // Trace in the same 1000-unit space in which the curve was measured.
        brush.translate(gx - frame.x, gy - frame.y);
        brush.scale(gw / 1000, gh / 1000);
        trace(stroke.length, progress);
        const path = stroke.path;
        if (mark.fill) {
          brush.fillStyle = mark.fill;
          brush.globalAlpha = fillOpacity;
          brush.fill(path);
          brush.globalAlpha = 1;
        }
        brush.lineWidth = (mark.weight * 1000) / Math.sqrt(gw * gh);
        brush.strokeStyle = color;
        brush.stroke(path);
        brush.restore();
        continue;
      }
      brush.beginPath();
      switch (mark.kind) {
        case 'circle':
          const a = Math.max(w / 2, 6),
            b = Math.max(h / 2, 6);
          trace(Math.PI * (3 * (a + b) - Math.sqrt((3 * a + b) * (a + 3 * b))), progress);
          brush.ellipse(
            left + w / 2,
            top + h / 2,
            Math.max(w / 2, 6),
            Math.max(h / 2, 6),
            0,
            0,
            Math.PI * 2
          );
          break;
        case 'dot':
          brush.arc(x, y, 6 * progress, 0, Math.PI * 2);
          break;
        case 'box':
        case 'highlight':
          const radius = Math.min(w / 4, h / 4, 8);
          trace(2 * (w + h) - (8 - 2 * Math.PI) * radius, progress);
          brush.roundRect(left, top, w, h, radius);
          break;
        case 'arrow': {
          brush.moveTo(x, y);
          const shaft = Math.min(1, progress / 0.8);
          brush.lineTo(x + shaft * (u - x), y + shaft * (v - y));
          if (shaft < 1) break;
          const a = Math.atan2(v - y, u - x),
            len = (Math.min(20, Math.hypot(w, h) * 0.35) * (progress - 0.8)) / 0.2;
          for (const t of [a - 0.48, a + 0.48]) {
            brush.moveTo(u, v);
            brush.lineTo(u - Math.cos(t) * len, v - Math.sin(t) * len);
          }
          break;
        }
        default:
          brush.moveTo(x, y);
          let length = 0;
          for (let i = 1; i < points.length; i++) {
            const [px, py] = points[i],
              [prevX, prevY] = points[i - 1];
            length += Math.hypot(px - prevX, py - prevY);
            brush.lineTo(px, py);
          }
          trace(length, progress);
      }
      brush.globalAlpha = mark.kind === 'dot' ? 1 : fillOpacity;
      if (mark.fill) {
        brush.fillStyle = mark.fill;
        brush.fill();
      } else if (mark.kind === 'highlight' || mark.kind === 'dot') {
        brush.fillStyle = color + (mark.kind === 'highlight' ? '50' : 'ff');
        brush.fill();
      }
      brush.globalAlpha = 1;
      brush.lineWidth = mark.weight + 3;
      brush.strokeStyle = '#091422ce';
      brush.stroke();
      brush.lineWidth = mark.weight;
      brush.strokeStyle = color;
      brush.stroke();
      brush.restore();
      if (mark.label && progress >= 0.9)
        captions.push({ x: left, y: top, bottom: top + h, color, text: mark.label });
    }
    brush.font = '600 13px system-ui';
    const occupied = [];
    for (const { x, y, bottom, color, text } of captions) {
      const width = Math.min(260, Math.ceil(brush.measureText(text).width) + 18);
      const left = Math.max(5, Math.min(innerWidth - width - 5, x));
      const baseline = [y - 33, bottom + 8, y - 62, bottom + 37].find(
        (top) =>
          top >= 4 &&
          top + 25 < innerHeight &&
          !occupied.some(
            (b) => Math.abs(b.top - top) < 27 && b.left < left + width && left < b.right
          )
      );
      if (baseline === undefined) continue;
      occupied.push({ left, top: baseline, right: left + width });
      brush.beginPath();
      brush.roundRect(left, baseline, width, 25, 8);
      brush.fillStyle = '#0d1526';
      brush.fill();
      brush.strokeStyle = color;
      brush.lineWidth = 1.5;
      brush.stroke();
      brush.fillStyle = 'white';
      brush.fillText(text, left + 9, baseline + 17, width - 18);
    }
  }
  let strokes = [];
  let path = null;
  let pointer = null;
  let pending = false;

  function paint([x, y], [a, b]) {
    pen.beginPath();
    if (x === a && y === b) {
      pen.arc(x, y, 4, 0, Math.PI * 2);
      pen.fill();
    } else {
      pen.moveTo(x, y);
      pen.lineTo(a, b);
      pen.stroke();
    }
  }
  function render() {
    const ratio = window.devicePixelRatio || 1;
    pointers.width = innerWidth * ratio;
    pointers.height = innerHeight * ratio;
    pointers.style.inlineSize = innerWidth + 'px';
    pointers.style.blockSize = innerHeight + 'px';
    pen.scale(ratio, ratio);
    pen.lineCap = 'round';
    pen.strokeStyle = pen.fillStyle = 'rgb(255 69 125)';
    pen.lineWidth = 4;
    for (const line of strokes) {
      line.forEach((p, i) => paint(line[i - 1] || p, p));
    }
    undo.disabled = apply.disabled = !strokes.length;
  }
  function point(e) {
    if (!path || e.pointerId !== pointer || path.length >= 1024) return;
    const p = [e.clientX, e.clientY];
    const last = path.at(-1);
    if (last && Math.hypot(p[0] - last[0], p[1] - last[1]) < 2) return;
    path.push(p);
    paint(last || p, p);
  }
  function drawing(region, preserve) {
    if (!preserve) {
      stopAnimation();
      ink.width = 0;
    } else if (animation !== undefined) {
      window.cancelAnimationFrame(animation);
      animation = undefined;
      scene.elapsed = Infinity;
      illustrate();
    }
    spots.replaceChildren();
    document.body.className = (region ? 'draw region' : 'draw') + (preserve ? ' preserved' : '');
    pending = false;
    path = pointer = null;
    strokes = [];
    render();
  }
  function finish(cancel = false) {
    if (pending || !document.body.classList.contains('draw')) return;
    if (!cancel && document.body.classList.contains('region') && !strokes.length) return;
    pending = true;
    path = pointer = null;
    window.__TAURI_INTERNALS__.invoke('stage_done', cancel ? {} : { strokes }).catch(() => {
      pending = false;
    });
  }
  function undoLast() {
    if (!path && strokes.length) {
      strokes.pop();
      render();
    }
  }
  undo.onclick = undoLast;
  apply.onclick = () => finish();
  document.getElementById('cancel').onclick = () => finish(true);
  window.addEventListener('resize', () => {
    if (document.body.classList.contains('draw')) render();
    if (scene) illustrate();
  });
  window.addEventListener('contextmenu', (e) => e.preventDefault());
  window.addEventListener('pointerdown', (e) => {
    if (
      pending ||
      path ||
      tools.contains(e.target) ||
      !document.body.classList.contains('draw') ||
      (e.button !== 0 && !(e.ctrlKey && e.button === 2)) ||
      strokes.length >= 32
    )
      return;
    e.preventDefault();
    pointer = e.pointerId;
    document.body.setPointerCapture(pointer);
    path = [];
    strokes.push(path);
    point(e);
    undo.disabled = apply.disabled = false;
  });
  window.addEventListener('pointermove', point);
  window.addEventListener('pointerup', (e) => {
    if (e.pointerId !== pointer) return;
    point(e);
    path = pointer = null;
  });
  window.addEventListener('pointercancel', (e) => {
    if (e.pointerId !== pointer) return;
    path = pointer = null;
    undoLast();
  });
  let escapeCancels = true;
  window.addEventListener('keydown', (e) => {
    if (escapeCancels && e.key === 'Escape') return finish(true);
    if (!document.body.classList.contains('region')) return;
    if (e.key === 'Enter' && !tools.contains(e.target)) finish();
    else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') undoLast();
    else return;
    e.preventDefault();
  });

  window.__uuliStage = {
    annotate(frame, marks, previous = 0) {
      if (previous && scene) stopAnimation();
      else this.rest();
      document.body.className = 'annotated';
      animate(frame, marks, previous);
    },
    spots(rects) {
      spots.replaceChildren(
        ...rects.map((r) => {
          const el = document.createElement('div');
          el.className = 'spot';
          el.style.insetInlineStart = r.x + 'px';
          el.style.insetBlockStart = r.y + 'px';
          el.style.inlineSize = r.w + 'px';
          el.style.blockSize = r.h + 'px';
          return el;
        })
      );
    },
    near(index) {
      [...spots.children].forEach((el, i) => el.classList.toggle('near', i === index));
    },
    dropBackdrop() {
      stopAnimation();
      ink.width = 0;
    },
    resume() {
      strokes = [];
      path = pointer = null;
      document.body.className = 'annotated';
      pointers.width = 0;
    },
    draw(useEscape = true, preserve = false) {
      escapeCancels = useEscape;
      drawing(false, preserve);
    },
    finish() {
      finish();
    },
    pick(useEscape = true, preserve = false) {
      escapeCancels = useEscape;
      drawing(true, preserve);
    },
    rest() {
      stopAnimation();
      strokes = [];
      path = pointer = null;
      ink.width = 0;
      pointers.width = 0;
      spots.replaceChildren();
      document.body.className = '';
    }
  };
})();
