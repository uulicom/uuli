const outcomes = ['enter', 'exit', 'clear', 'undo', 'restore', 'storage-failed'] as const;
export function recordGrid(outcome: (typeof outcomes)[number]) {
  if (!outcomes.includes(outcome)) return;
  void fetch('/api/diagnostics/screen', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ screen: 'multi-chat', outcome })
  }).catch(() => {});
}
