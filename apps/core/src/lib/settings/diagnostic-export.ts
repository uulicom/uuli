import { DAY_MS } from '@uuli/contract';
import { fieldTime, fieldValue } from '../keepers/custom-due.ts';

type DiagnosticRange =
  | { range: 'day' | 'week' }
  | { range: 'custom'; from: number; to: number }
  | { range: 'incident'; request: string };

export const unavailable = 'Uuli can’t reach diagnostics right now. Try again in a moment.';

// Local date fields have minute precision. Include the whole last minute, through now.
export function customRange(
  start: string,
  end: string,
  now: number,
  days = 7
): DiagnosticRange | null {
  const first = fieldTime(start);
  const last = fieldTime(end);
  const earliest = now - days * DAY_MS;
  if (
    !first ||
    !last ||
    fieldValue(first) !== start ||
    fieldValue(last) !== end ||
    first > last ||
    last.getTime() > now
  )
    return null;
  if (first.getTime() + 60000 <= earliest) return null;
  const from = Math.max(first.getTime(), earliest);
  const to = Math.min(last.getTime() + 59999, now);
  return to > from ? { range: 'custom', from, to } : null;
}

type Action = { action: 'clear' } | ({ action: 'export' } & DiagnosticRange);

// The core returns a specific reason even when the request failed.
export async function changeDiagnostics(action: Action): Promise<string> {
  try {
    const response = await fetch('/api/diagnostics', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(action)
    });
    const result = await response.json();
    if (response.ok && result.ok) {
      if (action.action === 'clear') return 'Diagnostic history cleared.';
      if (result.file) return `Saved ${result.file} in Downloads. Nothing was sent.`;
    }
    if (action.action === 'export') {
      if (result.reason === 'empty')
        return action.range === 'incident'
          ? 'Uuli no longer has diagnostics for this interruption.'
          : 'No diagnostics for this time. Try a different time range.';
      if (result.reason === 'write')
        return 'Uuli couldn’t save the ZIP. Check access to Downloads and available space.';
      if (result.reason === 'invalid' && action.range === 'custom')
        return 'Choose a time in the last 7 days.';
    }
  } catch {
    // Keep raw server errors out of both the chat and Settings.
  }
  return unavailable;
}
