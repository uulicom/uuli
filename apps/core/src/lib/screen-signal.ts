/** Stop waiting when the screen goes away or the request takes too long. */
export function screenSignal(signal: AbortSignal, ms = 15_000): AbortSignal {
  if (signal.aborted) return signal;
  const deadline = AbortSignal.timeout(ms);
  // Keep the deadline reachable from the screen. WebKit can lose a timeout
  // that is only referenced through AbortSignal.any during a stalled request.
  const combined = new AbortController();
  function cancel() {
    signal.removeEventListener('abort', cancel);
    deadline.removeEventListener('abort', cancel);
    combined.abort(signal.aborted ? signal.reason : deadline.reason);
  }
  signal.addEventListener('abort', cancel);
  deadline.addEventListener('abort', cancel);
  return combined.signal;
}
