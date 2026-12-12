// The page's hooks. An error the page hits (a load or a render that throws) goes to the server's
// log with its stack (`#lib/report-error.ts`), so "500 Internal Error" on screen is never silent.
import type { HandleClientError } from '@sveltejs/kit/hooks';
import { reportError } from '#lib/report-error.ts';

export const handleError: HandleClientError = ({ kind, error }) => {
  // A page that is not there, or a request refused on purpose, is not a failure: only what code
  // threw is.
  if (kind === 'unknown') reportError(error, 'the page');
};
