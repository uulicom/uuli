// Only in-flight ledger rows may contribute to the Team display.
type Window = { used: number; limit: number };
type Sample = { tokens?: number; context?: Window };
const active = new Map<string, Sample>();

export function trackUsage(id: string) {
  const sample: Sample = {};
  const messages = new Map<string, number>();
  let completed = 0;
  active.set(id, sample);
  return {
    context(event: Record<string, unknown>) {
      const { used, limit } = event;
      if (event.type === 'context.compacted') delete sample.context;
      if (
        event.type === 'context.window' &&
        typeof used === 'number' &&
        Number.isSafeInteger(used) &&
        used >= 0 &&
        typeof limit === 'number' &&
        Number.isSafeInteger(limit) &&
        limit > 0 &&
        used <= limit
      )
        sample.context = { used, limit };
    },
    // Codex reports a running turn delta. Claude may repeat a message across blocks.
    report(tokens: number | null, message?: string) {
      if (!tokens || !Number.isSafeInteger(tokens) || tokens < 0) return;
      if (!message) sample.tokens = tokens;
      else {
        sample.tokens = (sample.tokens ?? 0) - (messages.get(message) ?? 0) + tokens;
        messages.set(message, tokens);
      }
    },
    // A result covers all its steps. Another prompt can follow on the same ledger row.
    result(tokens: number | null) {
      if (tokens !== null && Number.isSafeInteger(tokens) && tokens >= 0)
        sample.tokens = completed + tokens;
      completed = sample.tokens ?? completed;
      messages.clear();
    },
    close() {
      active.delete(id);
    }
  };
}

export function liveUsage(ids: string[] | null) {
  let tokens = 0;
  let context: Window | undefined;
  for (const id of new Set(ids)) {
    const sample = active.get(id);
    tokens += sample?.tokens ?? 0;
    context = sample?.context ?? context;
  }
  return tokens || context ? { tokens, context } : undefined;
}
