// Only server-authored outcomes belong here. Never use a URL, command output,
// user-entered value or the original request as the new instruction.
export function continuationPrompt(update: string) {
  return (
    'Uuli update: ' +
    update +
    ' Continue the pending user request from this conversation. Check prior results and do not repeat completed actions. If the request is unclear or an outcome is uncertain, ask before acting.'
  );
}

// Check the entire interval. A later question must not hide an earlier stop.
export function repairBarrier(
  messages: readonly {
    id: string;
    role: string;
    text: string;
    trail?: { stopped?: boolean; internalPrompt?: boolean; teamRun?: string } | null;
  }[],
  line: string,
  parentRun?: string
) {
  const start = messages.findIndex(
    (m) => m.id === line && m.role === 'you' && !m.trail?.internalPrompt
  );
  if (start < 0) return 'missing';
  for (const message of messages.slice(start)) {
    if (message.trail?.teamRun && message.trail.teamRun !== parentRun) return 'team';
    if (message.trail?.stopped) return 'cancelled';
    if (message.id === line || message.role !== 'you' || message.trail?.internalPrompt) continue;
    const text = message.text.replace(/\s+/g, ' ');
    if (
      /\b(stop|cancel|pause|hold off|hold on|wait|never ?mind|scratch that|forget (it|that)|leave it|instead|supersede|revoke|(?:do not|don['’]?t)(?! (?:know|understand|remember|see|think)\b)|no longer|abandon|abort|only investigate|just explain)\b/i.test(
        text
      )
    )
      return 'cancelled';
  }
}
