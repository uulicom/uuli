// Only these fixed reasons may reach diagnostics or chat. Never include server output.
export const localStops = {
  'local-catalog': 'Uuli couldn’t load the tools for this chat. Try again.',
  'local-incomplete': 'The local model stopped before finishing its answer.',
  'local-limit': 'The local model ran out of room. Try a shorter request or start a new chat.',
  'local-no-tools': 'The local model requested a tool, but no tools are available in this chat.',
  'local-invalid-call': 'The local model sent an incomplete tool request.',
  'local-repeat':
    'The local model kept repeating a failed tool request. Check any changes before trying again.',
  'local-tool-limit':
    'The local model made too many tool requests. Check any changes before trying again.'
};
export type LocalStop = keyof typeof localStops;
export function isLocalStop(reason: string): reason is LocalStop {
  return Object.hasOwn(localStops, reason);
}
