import { atChatTail } from './activity.ts';

type View = Pick<HTMLElement, 'scrollTop' | 'scrollHeight' | 'clientHeight'>;

export function tailPosition(view: View) {
  let following = true;
  let last = view.scrollTop;
  let end = view.scrollHeight - view.clientHeight;
  let paintedEnd = end;

  // WebKit can clamp scrollTop while a card is removed and put back in the same
  // frame. Only an intentional move should break the pin during that layout.
  function scroll(layout = false) {
    if (!view.clientHeight) return;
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
  function resize(layout = false) {
    if (!view.clientHeight) return;
    // A reader can move up between the last scroll event and the next paint.
    scroll(layout);
    if (following && last < end) {
      view.scrollTop = view.scrollHeight;
      last = view.scrollTop;
    }
  }
  return { scroll, resize };
}

export function followTail(view: HTMLElement, content: HTMLElement) {
  const tail = tailPosition(view);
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
  const scroll = () => tail.scroll(changed && !moving);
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
    jumped: () => tail.scroll(),
    destroy() {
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
