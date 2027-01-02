export const previewSizes = [
  ['Mobile', 390, 844],
  ['Tablet', 820, 1180],
  ['Desktop', 1280, 800],
  ['Full', 0, 0]
] as const;

// Native and sandboxed previews handle the original click themselves. Let
// their containing pane and tile select themselves without taking keyboard focus.
export function onPreviewActivate(node: HTMLElement, activate: () => void) {
  node.addEventListener('previewactivate', activate);
  return () => node.removeEventListener('previewactivate', activate);
}

export function staticPreviewFocus(frame: HTMLIFrameElement) {
  function checkFocus() {
    requestAnimationFrame(() => {
      if (frame.isConnected && document.activeElement === frame)
        frame.dispatchEvent(new Event('previewactivate', { bubbles: true }));
    });
  }
  window.addEventListener('blur', checkFocus);
  return () => window.removeEventListener('blur', checkFocus);
}

// Place the native child over the visible part of its card. Never give the
// child Tauri's JavaScript bridge, the request URL or the chat's cookies.
type Shell = {
  invoke(name: string, args: Record<string, unknown>): Promise<[number, string | null]>;
};

export function previewBounds(node: HTMLElement, canMask = false) {
  if (document.hidden || node.closest('[inert]') || document.querySelector('dialog[open]'))
    return null;
  const r = node.getBoundingClientRect();
  if (!r.width || !r.height || r.bottom <= 0 || r.top >= innerHeight) return null;
  let x = Math.max(0, r.left),
    y = Math.max(0, r.top);
  let right = Math.min(innerWidth, r.right),
    bottom = Math.min(innerHeight, r.bottom);
  for (let el = node.parentElement; el; el = el.parentElement) {
    const style = getComputedStyle(el);
    if (style.visibility === 'hidden') return null;
    if (style.overflowX === 'visible' && style.overflowY === 'visible') continue;
    const p = el.getBoundingClientRect();
    x = Math.max(x, p.left);
    y = Math.max(y, p.top);
    right = Math.min(right, p.right);
    bottom = Math.min(bottom, p.bottom);
  }
  if (right - x < 4 || bottom - y < 4) return null;
  // Native children sit above DOM portals. A menu on a wide card can fall
  // entirely between hit tests, so measure it against the visible clip.
  let left = right,
    top = bottom,
    end = x,
    base = y;
  for (const layer of document.querySelectorAll<HTMLElement>(
    '[data-bits-floating-content-wrapper]'
  )) {
    if (layer.contains(node) || getComputedStyle(layer).visibility === 'hidden') continue;
    const box = layer.getBoundingClientRect();
    if (
      !box.width ||
      !box.height ||
      box.right <= x ||
      box.left >= right ||
      box.bottom <= y ||
      box.top >= bottom
    )
      continue;
    if (!canMask) return null;
    left = Math.min(left, Math.floor(box.left));
    top = Math.min(top, Math.floor(box.top));
    end = Math.max(end, Math.ceil(box.right));
    base = Math.max(base, Math.ceil(box.bottom));
  }
  const cutout = end > left ? [left, top, end - left, base - top] : undefined;
  // The rounded window corners and the Mac resize handle are outside
  // the hit region, even when the entire tab is unobstructed.
  const dx = Math.min(24, (right - x) / 4),
    dy = Math.min(24, (bottom - y) / 4);
  for (const a of [x + dx, (x + right) / 2, right - dx]) {
    for (const b of [y + dy, (y + bottom) / 2, bottom - dy]) {
      if (cutout && a >= left && a < end && b >= top && b < base) continue;
      if (!node.contains(document.elementFromPoint(a, b))) return null;
    }
  }
  return {
    cutout,
    bounds: [
      innerWidth,
      r.left,
      r.top,
      r.width,
      r.height,
      x,
      y,
      right - x,
      bottom - y,
      Number(node.dataset.width) ||
        (node.dataset.height !== undefined ? 0 : (node.closest('main')?.clientWidth ?? 1280)),
      // Inline cards use automatic height without a scrollbar. Tabs use 0 or a fixed height.
      node.dataset.height === undefined ? -1 : Number(node.dataset.height) || 0
    ]
  };
}

// The chat moves synchronously with scroll. The separate WebKit view cannot.
// Keep it parked through a burst of streamed lines, then reuse the same page.
export function previewMotion() {
  let position = '';
  let until = 0;
  return (rect: number[] | null, expanded: boolean, time: number, streaming: boolean) => {
    if (expanded) {
      position = '';
      until = 0;
      return false;
    }
    const next = rect ? rect.slice(1, 5).map(Math.round).join(',') : 'hidden';
    if (position && next !== position) until = time + (streaming ? 280 : 140);
    position = next;
    return time < until;
  };
}

// A desktop ticket lasts ten seconds. Wait for the same visible surface that
// placePreview requires before asking the core to authorize the app.
export function whenPreviewVisible(node: HTMLElement, canMask: boolean, open: () => void) {
  let frame: number;
  function check() {
    if (previewBounds(node, canMask)) open();
    else frame = requestAnimationFrame(check);
  }
  frame = requestAnimationFrame(check);
  return () => cancelAnimationFrame(frame);
}

// Only a scroll that would move a visible card waits for native placement.
// A pointer or keyboard interaction takes precedence over following text.
type Prepare = (view: HTMLElement) => Promise<boolean> | undefined;
const prepare = new Set<Prepare>();
export function preparePreviewScroll(view: HTMLElement) {
  const tasks = [...prepare].map((fn) => fn(view)).filter(Boolean);
  if (tasks.length) return Promise.all(tasks).then((results) => results.every(Boolean));
}

export function placePreview(
  source: string | { ticket: string; reopen: () => void },
  target: () => HTMLElement | undefined,
  pinned: () => boolean,
  streaming: () => boolean,
  onStill: (url: string) => void,
  onState: (s: 'ready' | 'static' | 'loading') => void,
  sync?: (exchange: (packet: string) => Promise<string | undefined>) => Promise<void>,
  browser?: { direction: -1 | 0 | 1; history: number },
  canMask = !!browser
) {
  const shell = (window as Window & { __TAURI_INTERNALS__?: Shell }).__TAURI_INTERNALS__;
  if (!shell || (typeof source === 'string' && source.length > 2 * 1024 * 1024)) {
    onState('static');
    return;
  }
  const id = crypto.randomUUID();
  let sent = false,
    ended = false,
    busy = false,
    last = '',
    lastTime = 0,
    frame = 0,
    hiddenSince = 0;
  let state = 'loading';
  const moving = previewMotion();
  let captureAfter = 0,
    pollUntil = 0;
  let stillWidth = '';
  let holdUntil = 0;
  let preparing = false;
  const beforeScroll: Prepare = (view) => {
    const node = target();
    if (
      ended ||
      !sent ||
      !node ||
      node.dataset.height !== undefined ||
      !view.contains(node) ||
      !previewBounds(node, canMask)
    )
      return;
    if (performance.now() < holdUntil) {
      holdUntil = performance.now() + 180;
      return;
    }
    if (busy || preparing) return Promise.resolve(false);
    if (state === 'ready' && !stillWidth && pollUntil > performance.now())
      return Promise.resolve(false);
    preparing = true;
    // The Mac confirms the live surface has yielded before the DOM moves.
    return shell
      .invoke('artifact', { id, bounds: [innerWidth, 0, 0, 0, 0, 0, 0, 0, 0, 1280, 0, 2] })
      .then(
        ([status]) => {
          if (status === 3) return false;
          holdUntil = performance.now() + 180;
          last = '';
          return true;
        },
        () => true
      )
      .finally(() => {
        preparing = false;
      });
  };
  function activate(event: Event) {
    if (ended || !sent || (event as CustomEvent).detail !== id) return;
    const node = target();
    if (node?.isConnected && previewBounds(node, canMask))
      node.dispatchEvent(new Event('previewactivate', { bubbles: true }));
  }
  window.addEventListener('uuli-preview-activate', activate);
  prepare.add(beforeScroll);
  let exchangeWork: Promise<void> | undefined;
  const exchange = async (packet: string) => {
    const [, reply] = await shell.invoke('artifact', { id, packet });
    return reply || undefined;
  };
  const timer = sync
    ? setInterval(() => {
        if (ended || !sent || state !== 'ready' || exchangeWork || document.hidden) return;
        exchangeWork = sync(exchange).finally(() => {
          exchangeWork = undefined;
        });
      }, 300)
    : undefined;
  const release = () => {
    clearInterval(timer);
    if (!sent) return;
    sent = false;
    const remove = () => void shell.invoke('artifact', { id }).catch(() => {});
    if (!sync || state !== 'ready') {
      remove();
      return;
    }
    // Park the native child immediately, then drain the iframe's last
    // postMessage before destroying it, including a click just before Back.
    void shell
      .invoke('artifact', { id, bounds: [innerWidth, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1] })
      .catch(() => {});
    void (async () => {
      await exchangeWork;
      await sync(exchange);
      await new Promise((resolve) => setTimeout(resolve, 75));
      await sync(exchange);
    })().finally(remove);
  };
  const step = async (time: number) => {
    if (ended) return;
    frame = requestAnimationFrame(step);
    if (busy || preparing) return;
    const node = target();
    const placement = node ? previewBounds(node, canMask) : null;
    const rect = placement?.bounds ?? null;
    const cutout = placement?.cutout;
    const expanded = node?.dataset.height !== undefined;
    const answering = streaming();
    const parked = moving(rect, expanded, time, answering) || (!expanded && time < holdUntil);
    const width = rect ? String(rect[9]) : '';
    const hasStill = width && width === stillWidth;
    const visible = rect && !expanded && (!parked || !hasStill);
    if (!visible) captureAfter = 0;
    if (!rect) {
      if (!sent) return;
      hiddenSince ||= time;
      if (!pinned() && time - hiddenSince > 15000) {
        release();
        last = '';
        return;
      }
    } else hiddenSince = 0;
    if (parked && !sent) return;
    // Let the initial load paint before taking a still. Never sample the
    // full tab or the surrounding chat. Poll briefly for the async reply.
    if (visible && state === 'ready') {
      if (!hasStill && pollUntil > 0 && time >= pollUntil) {
        captureAfter = 0;
        pollUntil = 0;
      }
      captureAfter ||= time + 120;
    }
    const capture = !!captureAfter && time >= captureAfter;
    if (capture) {
      captureAfter = Infinity;
      pollUntil = time + 1200;
    }
    const bounds =
      rect && !(parked && hasStill)
        ? [...rect, Number(parked)]
        : [innerWidth, 0, 0, 0, 0, 0, 0, 0, 0, 1280, 0, 1];
    const next = (cutout ? bounds.concat(cutout) : bounds).join(',');
    if (
      !capture &&
      !browser?.direction &&
      next === last &&
      time - lastTime < (state === 'loading' || time < pollUntil ? 100 : 1000)
    )
      return;
    last = next;
    lastTime = time;
    busy = true;
    try {
      const navigation = browser?.direction;
      if (browser) browser.direction = 0;
      const task = shell.invoke('artifact', {
        navigation,
        id,
        bounds,
        cutout,
        capture,
        ...(sent ? {} : typeof source === 'string' ? { html: source } : { ticket: source.ticket })
      });
      sent = true;
      const [result, still] = await task;
      if (ended) return;
      if (browser) browser.history = Number(still) || 0;
      else if (still) {
        stillWidth = width;
        pollUntil = 0;
        onStill('data:image/png;base64,' + still);
      }
      if (result < 0) throw Error();
      if (!result) {
        if (typeof source !== 'string') {
          // The desktop retires unobserved views while the window is asleep.
          // Only recover a previously loaded app, with a fresh server check.
          if (state !== 'ready') throw Error();
          ended = true;
          source.reopen();
          return;
        }
        sent = false;
        last = '';
      }
      state = result === 2 ? 'ready' : 'loading';
      onState(result === 2 ? 'ready' : 'loading');
    } catch {
      ended = true;
      release();
      onState('static');
    } finally {
      busy = false;
    }
  };
  frame = requestAnimationFrame(step);
  return () => {
    ended = true;
    window.removeEventListener('uuli-preview-activate', activate);
    prepare.delete(beforeScroll);
    cancelAnimationFrame(frame);
    release();
  };
}
