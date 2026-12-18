import { atChatTail } from './activity.ts';

type View = Pick<HTMLElement, 'scrollTop' | 'scrollHeight' | 'clientHeight'>;

// A scroll event from a previous write can arrive after another message landed.
// Compare against the last position we set, before the new bottom moved away.
export function tailPosition(view: View) {
  let following = true;
  let last = view.scrollTop;
  function scroll() {
    if (atChatTail(view)) following = true;
    else if (view.scrollTop < last) following = false;
    last = view.scrollTop;
  }
  function resize() {
    // A user can move up between the last scroll event and the next paint.
    if (view.scrollTop < last && !atChatTail(view)) following = false;
    if (following) view.scrollTop = view.scrollHeight;
    last = view.scrollTop;
  }
  return { scroll, resize };
}

export function followTail(view: HTMLElement, content: HTMLElement) {
  const tail = tailPosition(view);
  tail.resize();
  const observer = new ResizeObserver(tail.resize);
  observer.observe(view);
  observer.observe(content);
  view.addEventListener('scroll', tail.scroll);
  return () => {
    observer.disconnect();
    view.removeEventListener('scroll', tail.scroll);
  };
}
