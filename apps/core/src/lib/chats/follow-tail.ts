import { preparePreviewScroll } from './web-preview.ts';
import { atChatTail } from './activity.ts';

type View = Pick<HTMLElement, 'scrollTop' | 'scrollHeight' | 'clientHeight' | 'clientWidth'>;

export function tailPosition(view: View, beforeScroll?: () => Promise<boolean> | undefined) {
  let pending = false;
  let destroyed = false;
  let retry = 0;
  let following = true;
  let last = view.scrollTop;
  let end = view.scrollHeight - view.clientHeight;
  let paintedEnd = end;
  let width = view.clientWidth;
  let height = view.clientHeight;

  // WebKit can clamp scrollTop while a card is removed and put back in the same
  // frame. Only an intentional move should break the pin during that layout.
  function scroll(layout?: boolean) {
    // A tile can report a scroll before ResizeObserver sees the grid reflow.
    // Remember zero height too, since a hidden tile can return at its old size.
    const resized = width !== view.clientWidth || height !== view.clientHeight;
    width = view.clientWidth;
    height = view.clientHeight;
    if (!height) return;
    layout ??= resized;
    const next = view.scrollHeight - view.clientHeight;
    const top = Math.min(view.scrollTop, next);
    // During streaming a wheel event can land on the previous painted bottom
    // after a resize has already reported a new height.
    if (
      top >= next - 1 ||
      (top > last && ((layout && top === paintedEnd) || top >= end || atChatTail(view)))
    )
      following = true;
    else if (top < last && !layout) following = false;
    last = top;
    if (end !== next) paintedEnd = end;
    end = next;
  }
  function resize(layout?: boolean) {
    // A reader can move up between the last scroll event and the next paint.
    scroll(layout);
    if (!height || !following || last >= end || pending || destroyed) return;
    const ready = beforeScroll?.();
    if (!ready) return follow();
    pending = true;
    void ready.then((allowed) => {
      if (destroyed) return;
      if (!allowed) {
        retry = window.setTimeout(() => {
          pending = false;
          resize(true);
        }, 180);
        return;
      }
      pending = false;
      // The reader may have scrolled away while WebKit was responding.
      scroll();
      if (height && following && last < end) follow();
    });
  }
  function follow() {
    view.scrollTop = view.scrollHeight;
    last = view.scrollTop;
  }
  return {
    scroll,
    resize,
    // Sending a new message is an explicit return to the conversation.
    // Continue honoring a reader who scrolls away during a slow response.
    resume() {
      if (destroyed) return;
      following = true;
      resize(true);
    },
    destroy() {
      destroyed = true;
      if (retry) clearTimeout(retry);
    }
  };
}

export function followTail(view: HTMLElement, content: HTMLElement) {
  const tail = tailPosition(view, () => preparePreviewScroll(view));
  tail.resize();
  let frame = 0;
  let moving = false;
  let changed = false;
  function check() {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      if (changed) tail.resize(!moving);
      changed = moving = false;
      frame = 0;
    });
  }
  function navigate() {
    moving = true;
    check();
  }
  function wheel(event: WheelEvent) {
    if (event.deltaY < 0) navigate();
  }
  function key(event: KeyboardEvent) {
    if (
      event.defaultPrevented ||
      (event.target instanceof HTMLElement &&
        event.target.matches('input, textarea, select, [contenteditable]'))
    )
      return;
    if (
      ['ArrowUp', 'PageUp', 'Home', 'Tab'].includes(event.key) ||
      (event.shiftKey && event.key === ' ')
    )
      navigate();
  }
  function drag(event: PointerEvent) {
    if (event.buttons) navigate();
  }
  const scroll = () => tail.scroll(moving ? false : changed || undefined);
  // ResizeObserver misses replacements with the same final size. Include the
  // composer, whose textarea briefly shrinks when measuring the next draft.
  const mutations = new MutationObserver(() => {
    changed = true;
    check();
  });
  mutations.observe(view.parentElement ?? view, {
    subtree: true,
    childList: true,
    characterData: true,
    attributeFilter: ['style', 'class', 'open', 'hidden']
  });
  const observer = new ResizeObserver(() => tail.resize(!moving));
  observer.observe(view);
  observer.observe(content);
  view.addEventListener('scroll', scroll);
  view.addEventListener('wheel', wheel, { passive: true });
  window.addEventListener('keydown', key);
  view.addEventListener('pointermove', drag);
  return {
    jumped: () => tail.scroll(false),
    resume: () => tail.resume(),
    destroy() {
      tail.destroy();
      cancelAnimationFrame(frame);
      mutations.disconnect();
      observer.disconnect();
      view.removeEventListener('scroll', scroll);
      view.removeEventListener('wheel', wheel);
      window.removeEventListener('keydown', key);
      view.removeEventListener('pointermove', drag);
    }
  };
}
