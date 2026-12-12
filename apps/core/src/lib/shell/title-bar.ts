interface Shell {
  metadata: { currentWindow: { label: string } };
  invoke(command: string): Promise<unknown>;
}

const titleBarHeight = 40;
const controls = [
  'a',
  'button',
  'input',
  'select',
  'textarea',
  'label',
  'summary',
  'dialog',
  '[contenteditable]:not([contenteditable="false"])',
  '[tabindex]:not([tabindex="-1"])',
  '[role="button"]',
  '[role="link"]',
  '[role="separator"]',
  '[role="dialog"]'
].join(',');

/** The top strip moves the Mac window. A double-click there or on a page heading maximizes or restores it. */
export function installTitleBar() {
  const shell = (window as Window & { __TAURI_INTERNALS__?: Shell }).__TAURI_INTERNALS__;
  if (shell?.metadata.currentWindow.label !== 'main') return;

  function inHeader(event: MouseEvent) {
    const target = event.target;
    return (
      event.button === 0 &&
      !event.ctrlKey &&
      target instanceof Element &&
      !target.closest(controls) &&
      (event.clientY < titleBarHeight || !!target.closest('header:has(h1), h1'))
    );
  }

  let secondDown: MouseEvent | undefined;
  const down = (event: MouseEvent) => {
    secondDown = undefined;
    if (!inHeader(event)) return;
    if (event.detail === 2) {
      event.preventDefault();
      secondDown = event;
    } else if (event.detail === 1 && event.clientY < titleBarHeight) {
      event.preventDefault();
      void shell.invoke('plugin:window|start_dragging').catch(console.error);
    }
  };

  const up = (event: MouseEvent) => {
    const start = secondDown;
    secondDown = undefined;
    if (
      !start ||
      event.detail !== 2 ||
      event.clientX !== start.clientX ||
      event.clientY !== start.clientY ||
      !inHeader(event)
    )
      return;
    void shell.invoke('plugin:window|toggle_maximize').catch(console.error);
  };

  window.addEventListener('mousedown', down);
  window.addEventListener('mouseup', up);
  return () => {
    window.removeEventListener('mousedown', down);
    window.removeEventListener('mouseup', up);
  };
}
