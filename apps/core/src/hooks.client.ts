import type { HandleClientError } from '@sveltejs/kit/hooks';
import { reportError } from '#lib/report-error.ts';

export const handleError: HandleClientError = ({ kind, error }) => {
  // A page that is not there, or a request refused on purpose, is not a failure: only what code
  // threw is.
  if (kind === 'unknown') reportError(error, 'the page');
};

if (typeof window !== 'undefined') {
  window.addEventListener('error', (event) => reportError(event.error, 'the page'));
  window.addEventListener('unhandledrejection', (event) => reportError(event.reason, 'the page'));
}
