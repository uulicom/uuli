// An error the page hit, sent to the core so it is in the server's log with its stack. Without
// it an error in the browser shows "500 Internal Error" and leaves no trace on the Mac. It goes
// only to this Mac's own core, never further. Best effort: a report that fails is dropped.

/** At most this much of a message and of a stack is sent. */
const MESSAGE_MAX = 500;
const STACK_MAX = 4000;

/** What a report says: where it happened, the message and the stack, cut short. */
export interface PageError {
  where: string;
  path: string;
  message: string;
  stack: string;
}

/** An error as a report: anything thrown, an Error or not. */
export function pageError(error: unknown, where: string, path: string): PageError {
  const e = (error && typeof error === 'object' ? error : {}) as {
    message?: unknown;
    stack?: unknown;
  };
  const text = (v: unknown) => (typeof v === 'string' ? v : '');
  let message = text(e.message);
  if (!message)
    try {
      message = typeof error === 'object' ? JSON.stringify(error) : String(error);
    } catch {
      message = String(error);
    }
  return {
    where: where.slice(0, 80),
    path: path.slice(0, 200),
    message: message.slice(0, MESSAGE_MAX),
    stack: text(e.stack).slice(0, STACK_MAX)
  };
}

/** Sends the error to the core's log. Never throws. */
export function reportError(error: unknown, where: string): void {
  try {
    const body = JSON.stringify(pageError(error, where, location.pathname));
    void fetch('/api/page-error', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
      keepalive: true
    }).catch(() => {});
  } catch {
    // Nowhere to send it: the browser's console still has it.
  }
}
