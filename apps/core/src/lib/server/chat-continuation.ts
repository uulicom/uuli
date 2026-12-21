// Only server-authored outcomes belong here. Never use a URL, command output,
// user-entered value or the original request as the new instruction.
export function continuationPrompt(update: string) {
  return (
    'Uuli update: ' +
    update +
    ' Continue the pending user request from this conversation. Check prior results and do not repeat completed actions. If the request is unclear or an outcome is uncertain, ask before acting.'
  );
}
