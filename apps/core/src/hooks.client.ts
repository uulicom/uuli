import type { HandleClientError } from '@sveltejs/kit/hooks';
import { positions } from '#lib/diagnostic-frames.ts';
import { reportError } from '#lib/report-error.ts';

export const handleError: HandleClientError = ({ kind, error }) => {
  // A page that is not there, or a request refused on purpose, is not a failure: only what code
  // threw is.
  if (kind === 'unknown') reportError(error, 'the page', 'sveltekit');
};

if (typeof window !== 'undefined') {
  window.addEventListener('error', (event) => {
    if (/^ResizeObserver loop\b/i.test(event.message)) return;
    if (event.error != null) return reportError(event.error, 'the page', 'window-error');
    if (!event.filename || /[\s@(?#]/.test(event.filename)) return;
    // WebKit can supply only the source location. Apply the same allowlist as for stack frames.
    const location = new Error();
    location.stack = event.filename + ':' + event.lineno + ':' + event.colno;
    if (positions(location, 'client').length) reportError(location, 'the page', 'window-error');
  });
  window.addEventListener('unhandledrejection', (event) =>
    reportError(event.reason, 'the page', 'rejection')
  );
}
