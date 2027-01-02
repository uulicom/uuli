// Only the shell's two local views participate. Discovery carries a one-use
// channel name, never the draft, chat identity or spoken words.
const discovery = 'uuli-composer-dictation';
const lifetime = 12 * 60_000;

function focused(box: HTMLTextAreaElement) {
  return (
    box.isConnected &&
    document.hasFocus() &&
    document.activeElement === box &&
    !box.disabled &&
    !box.readOnly &&
    !box.closest('[inert]') &&
    !document.querySelector('dialog[open],[aria-modal=true]')
  );
}

// WebKit can leave a focused textarea without a selection after navigation.
// Repair only a missing caret. Never collapse a selection the user made.
type Selection = Pick<
  HTMLTextAreaElement,
  'value' | 'selectionStart' | 'selectionEnd' | 'selectionDirection'
>;
export function restoreCaret(box: HTMLTextAreaElement, prior?: Selection) {
  if (!focused(box) || window.getSelection()?.rangeCount !== 0) return;
  const { selectionStart, selectionEnd, selectionDirection } =
    prior?.value === box.value ? prior : box;
  box.setSelectionRange(selectionStart, selectionEnd, selectionDirection);
}

export function watchComposer(box: HTMLTextAreaElement) {
  const events = new AbortController();
  const options = { signal: events.signal };
  let last: Selection | undefined;
  const restore = () => restoreCaret(box, last);
  // WebKit can report zero for both offsets once the selection disappears.
  function selectionChanged() {
    if (!focused(box)) return;
    if (window.getSelection()?.rangeCount === 0) return restore();
    const { value, selectionStart, selectionEnd, selectionDirection } = box;
    last = { value, selectionStart, selectionEnd, selectionDirection };
  }
  document.addEventListener('selectionchange', selectionChanged, options);
  box.addEventListener('input', selectionChanged, options);
  window.addEventListener('focus', restore, options);
  box.addEventListener('focus', restore, options);
  // The attachment rail makes the apparent input larger than the textarea.
  box.form?.addEventListener(
    'mousedown',
    (event) => {
      if (event.button !== 0 || event.defaultPrevented || !(event.target instanceof Element))
        return;
      const area = box.parentElement;
      if (
        !area ||
        (event.target !== area && event.target !== area.parentElement && event.target !== box.form)
      )
        return;
      if (event.clientY > area.getBoundingClientRect().bottom) return;
      event.preventDefault();
      box.focus({ preventScroll: true });
      restore();
    },
    options
  );
  if (!('__TAURI_INTERNALS__' in window) || typeof BroadcastChannel === 'undefined')
    return () => events.abort();
  const requests = new BroadcastChannel(discovery);
  let release: (() => void) | undefined;
  requests.onmessage = ({ data }) => {
    if (typeof data !== 'string' || !/^[a-f0-9-]{36}$/.test(data) || !focused(box)) return;
    release?.();
    restore();
    const { value, selectionStart: start, selectionEnd: end } = box;
    const reply = new BroadcastChannel(discovery + data);
    const until = Date.now() + lifetime;
    const timer = setTimeout(close, lifetime);
    let changed = false;
    const invalidate = () => {
      changed = true;
    };
    function close() {
      clearTimeout(timer);
      box.removeEventListener('input', invalidate);
      box.removeEventListener('blur', invalidate);
      window.removeEventListener('blur', invalidate);
      reply.close();
      release = undefined;
    }
    release = close;
    box.addEventListener('input', invalidate);
    box.addEventListener('blur', invalidate);
    window.addEventListener('blur', invalidate);
    reply.onmessage = ({ data: payload }) => {
      const words = payload?.words;
      let result = 'moved';
      if (
        typeof words === 'string' &&
        words.trim() &&
        Date.now() < until &&
        Date.now() < payload.expires &&
        !changed &&
        focused(box) &&
        box.value === value &&
        box.selectionStart === start &&
        box.selectionEnd === end
      ) {
        // Use the browser's editing operation so Undo and normal draft checks run.
        const expected = value.slice(0, start) + words + value.slice(end);
        document.execCommand('insertText', false, words);
        result =
          box.value === expected &&
          box.selectionStart === start + words.length &&
          box.selectionEnd === box.selectionStart
            ? 'inserted'
            : 'unverified';
        // Let the composer resize after input. Leave mid-draft edits where WebKit put them.
        if (result === 'inserted' && end === value.length) {
          queueMicrotask(() => {
            if (
              focused(box) &&
              box.value === expected &&
              box.selectionStart === expected.length &&
              box.selectionEnd === expected.length
            )
              box.scrollTop = box.scrollHeight;
          });
        }
      }
      reply.postMessage(result);
      close();
    };
    reply.postMessage('ready');
  };
  return () => {
    events.abort();
    requests.close();
    release?.();
  };
}

export type ComposerHold = {
  cancel: () => void;
  deliver: (words: string) => Promise<'inserted' | 'moved' | 'unverified'>;
};

export function holdComposer(): Promise<ComposerHold | null> {
  if (typeof BroadcastChannel === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    const id = crypto.randomUUID();
    const channel = new BroadcastChannel(discovery + id);
    const requests = new BroadcastChannel(discovery);
    let used = false;
    const timeout = setTimeout(() => {
      channel.close();
      resolve(null);
    }, 350);
    channel.onmessage = ({ data }) => {
      if (data !== 'ready') return;
      clearTimeout(timeout);
      channel.onmessage = null;
      resolve({
        cancel() {
          if (used) return;
          used = true;
          channel.postMessage(null);
          channel.close();
        },
        deliver(words) {
          if (used) return Promise.resolve('moved');
          used = true;
          return new Promise((done) => {
            const timer = setTimeout(() => {
              channel.close();
              done('unverified');
            }, 1200);
            channel.onmessage = ({ data }) => {
              clearTimeout(timer);
              channel.close();
              done(data === 'inserted' || data === 'moved' ? data : 'unverified');
            };
            channel.postMessage({ words, expires: Date.now() + 1200 });
          });
        }
      });
    };
    requests.postMessage(id);
    requests.close();
  });
}
