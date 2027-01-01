export const FOCUSABLE_SELECTOR =
  'button:not([disabled]), input:not([disabled]), a[href], select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"]):not([disabled])';

export interface FocusTarget {
  isConnected: boolean;
  focus(options?: { preventScroll?: boolean }): void;
}

export interface DialogLike {
  contains(node: unknown): boolean;
}

/**
 * Captures the element that should regain focus after Confirm closes. When triggered from a
 * transient popover menu item (e.g. Workspace options dropdown), resolves the owning trigger
 * button before the popover unmounts so focus does not fall back to document.body.
 */
export function captureReturnFocus(
  activeElement: Element | null | undefined,
  doc: Pick<Document, 'querySelector'> | null | undefined = typeof document !== 'undefined'
    ? document
    : null
): HTMLElement | null {
  if (!(activeElement instanceof HTMLElement)) return null;
  if (doc) {
    const popover = activeElement.closest<HTMLElement>('[data-popover-content], [role="menu"]');
    if (popover) {
      if (popover.id) {
        const controlled = doc.querySelector<HTMLElement>(
          `[aria-controls="${CSS.escape(popover.id)}"]`
        );
        if (controlled) return controlled;
      }
      const label = popover.getAttribute('aria-label');
      if (label) {
        const byLabel = doc.querySelector<HTMLElement>(
          `button[aria-expanded="true"][aria-label="${CSS.escape(label)}"], button[aria-label="${CSS.escape(label)}"]`
        );
        if (byLabel && !popover.contains(byLabel)) return byLabel;
      }
    }
  }
  return activeElement;
}

/**
 * Picks the element to restore focus to when Confirm closes: prefers an explicit connected
 * trigger captured before async review disabled it (e.g. Drawer footer End session button),
 * otherwise falls back to the current active element (e.g. Popover trigger after menu close).
 */
export function resolveReturnFocus<T extends FocusTarget>(
  returnFocus: T | null | undefined,
  activeElement: T | null | undefined
): T | null {
  if (returnFocus && returnFocus.isConnected) return returnFocus;
  if (activeElement && activeElement.isConnected) return activeElement;
  return null;
}

export function shouldRestoreFocus(
  dialog: DialogLike,
  activeElement: unknown,
  body: unknown
): boolean {
  return !activeElement || activeElement === body || dialog.contains(activeElement);
}

/**
 * Computes the next focus target when wrapping Tab / Shift+Tab inside a modal dialog,
 * or returns null when normal browser tab order within the dialog should proceed.
 */
export function nextTrappedFocus<T>(
  stops: readonly T[],
  activeElement: unknown,
  dialog: unknown,
  shiftKey: boolean
): T | null {
  if (!stops.length) return null;
  const first = stops[0];
  const last = stops[stops.length - 1];
  if (shiftKey && (activeElement === first || activeElement === dialog)) return last;
  if (!shiftKey && activeElement === last) return first;
  return null;
}

export function handleConfirmKey<T extends FocusTarget>(
  event: { key: string; shiftKey?: boolean; preventDefault(): void; stopPropagation(): void },
  options: {
    busy: boolean;
    oncancel: () => void;
    dialog: unknown;
    activeElement: unknown;
    stops: () => readonly T[];
  }
): 'cancel' | 'trap' | 'none' {
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    if (!options.busy) options.oncancel();
    return 'cancel';
  }
  if (event.key !== 'Tab' || !options.dialog) return 'none';
  const target = nextTrappedFocus(
    options.stops(),
    options.activeElement,
    options.dialog,
    Boolean(event.shiftKey)
  );
  if (!target) return 'none';
  event.preventDefault();
  target.focus();
  return 'trap';
}
