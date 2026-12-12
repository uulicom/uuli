// The stage's page. The shell calls `window.__uuliStage` (src-tauri/src/pill.rs):
//   spots(rects)  the twenty places the pill can land on this screen, each a small marker
//   near(index)   the one the pill would land on if dropped now
//   pick()        wait for a drag that marks a region
//   rest()        clear everything; the window is hidden
// It answers a pick once, through the shell's `stage_done`: the region in points from this
// screen's top left, or nothing when the person pressed Escape or only clicked.
(() => {
  const spots = document.getElementById('spots');
  const box = document.getElementById('box');
  const size = document.getElementById('size');
  let from = null;

  const done = (region) => {
    from = null;
    const invoke = window.__TAURI_INTERNALS__ && window.__TAURI_INTERNALS__.invoke;
    if (invoke) invoke('stage_done', region || {}).catch(() => {});
  };

  const marked = (e) => ({
    x: Math.min(from.x, e.clientX),
    y: Math.min(from.y, e.clientY),
    width: Math.abs(e.clientX - from.x),
    height: Math.abs(e.clientY - from.y)
  });

  const draw = (r) => {
    box.style.left = `${r.x}px`;
    box.style.top = `${r.y}px`;
    box.style.width = `${r.width}px`;
    box.style.height = `${r.height}px`;
    size.textContent = `${Math.round(r.width)} × ${Math.round(r.height)}`;
    // Under the region's corner, or above it at the bottom of the screen.
    const below = r.y + r.height + 30 < window.innerHeight;
    size.style.left = `${r.x}px`;
    size.style.top = `${below ? r.y + r.height + 6 : Math.max(0, r.y - 28)}px`;
  };

  window.addEventListener('pointerdown', (e) => {
    if (!document.body.classList.contains('pick') || e.button !== 0) return;
    from = { x: e.clientX, y: e.clientY };
    document.body.classList.add('marking');
    document.body.setPointerCapture(e.pointerId);
    draw(marked(e));
  });
  window.addEventListener('pointermove', (e) => {
    if (from) draw(marked(e));
  });
  window.addEventListener('pointerup', (e) => {
    if (from) done(marked(e));
  });
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && document.body.classList.contains('pick')) done(null);
  });

  window.__uuliStage = {
    spots(rects) {
      spots.replaceChildren(
        ...rects.map((r) => {
          const el = document.createElement('div');
          el.className = 'spot';
          // A small capsule in the middle of where the pill would sit, well inside its outline.
          el.style.left = `${r.x + r.w / 2 - 20}px`;
          el.style.top = `${r.y + r.h / 2 - 6}px`;
          return el;
        })
      );
    },
    near(index) {
      [...spots.children].forEach((el, i) => el.classList.toggle('near', i === index));
    },
    pick() {
      spots.replaceChildren();
      document.body.className = 'pick';
    },
    rest() {
      from = null;
      spots.replaceChildren();
      document.body.className = '';
    }
  };
})();
