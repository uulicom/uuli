export function recordGrid(outcome: 'enter' | 'exit') {
  if (outcome !== 'enter' && outcome !== 'exit') return;
  void fetch('/api/diagnostics/screen', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ screen: 'multi-chat', outcome })
  }).catch(() => {});
}
