// Both drawing modes use the same ink. A voice hold ends on key-up.
// A region waits for Done so a circle, arrow and dot can go together.
(() => {
  const spots = document.getElementById('spots');
  const tools = document.getElementById('tools');
  const undo = document.getElementById('undo');
  const apply = document.getElementById('apply');
  const ink = document.getElementById('ink');
  const brush = ink.getContext('2d');
  let strokes = [];
  let path = null;
  let pointer = null;
  let pending = false;

  function paint([x, y], [a, b]) {
    brush.beginPath();
    if (x === a && y === b) {
      brush.arc(x, y, 4, 0, Math.PI * 2);
      brush.fill();
    } else {
      brush.moveTo(x, y);
      brush.lineTo(a, b);
      brush.stroke();
    }
  }
  function render() {
    const ratio = window.devicePixelRatio || 1;
    ink.width = innerWidth * ratio;
    ink.height = innerHeight * ratio;
    ink.style.inlineSize = innerWidth + 'px';
    ink.style.blockSize = innerHeight + 'px';
    brush.scale(ratio, ratio);
    brush.lineCap = 'round';
    brush.strokeStyle = brush.fillStyle = 'rgb(255 69 125)';
    brush.lineWidth = 4;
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
  function drawing(region) {
    spots.replaceChildren();
    document.body.className = region ? 'draw region' : 'draw';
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
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') return finish(true);
    if (!document.body.classList.contains('region')) return;
    if (e.key === 'Enter' && !tools.contains(e.target)) finish();
    else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') undoLast();
    else return;
    e.preventDefault();
  });

  window.__uuliStage = {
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
    draw() {
      drawing(false);
    },
    finish() {
      finish();
    },
    pick() {
      drawing(true);
    },
    rest() {
      strokes = [];
      path = pointer = null;
      ink.width = 0;
      spots.replaceChildren();
      document.body.className = '';
    }
  };
})();
