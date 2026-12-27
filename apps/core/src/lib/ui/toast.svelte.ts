// One line at the bottom of the window, or above the element a page names, after you act: what
// happened, and Undo while it is still fresh. Acting where you read is only safe if a slip is
// one click to take back.

/** A line with one link in it: the words before it, the linked words, and the words after. */
export interface LinkedText {
  before: string;
  text: string;
  after: string;
  href: string;
}

export interface Toast {
  id: number;
  view?: string;
  /** The whole line, as plain text. */
  text: string;
  undo?: () => void | Promise<void>;
}

export const toasts = $state<{ list: Toast[]; above: HTMLElement | null }>({
  list: [],
  // An element toasts sit above, such as the chat's message box.
  above: null
});

let next = 1;

export function toast(text: string, undo?: Toast['undo']) {
  const id = next++;
  // One at a time: the newest thing you did is the one you might take back.
  toasts.list = [{ id, text, undo }];
  setTimeout(() => dismiss(id), undo ? 7000 : 3500);
}

export function dismiss(id: number) {
  toasts.list = toasts.list.filter((t) => t.id !== id);
}

export function savedToast() {
  const id = next++;
  toasts.list = [{ id, text: 'Saved to My Artifacts', view: '/artifacts' }];
  setTimeout(() => dismiss(id), 4200);
}
