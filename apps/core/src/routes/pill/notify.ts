export function hudEvent(outcome: 'shown' | 'opened' | 'failed' | 'answered') {
  void fetch('/api/diagnostics/hud', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ outcome })
  }).catch(() => {});
}
