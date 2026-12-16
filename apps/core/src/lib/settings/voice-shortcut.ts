type Keys = Pick<KeyboardEvent, 'code' | 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey'>;

/** Use physical keys so Option does not turn the shortcut into a special character. */
export function voiceShortcut(e: Keys): string | null {
  if (
    !(e.ctrlKey || e.altKey || e.metaKey) ||
    !/^(Key[A-Z]|Digit[0-9]|Space|Arrow(?:Up|Down|Left|Right))$/.test(e.code)
  )
    return null;
  return [
    e.ctrlKey && 'Control',
    e.altKey && 'Alt',
    e.shiftKey && 'Shift',
    e.metaKey && 'Command',
    e.code
  ]
    .filter(Boolean)
    .join('+');
}

export function shortcutLabel(keys: string) {
  return keys
    .replace(/\bAlt\b/, 'Option')
    .replace('ArrowUp', '↑')
    .replace('ArrowDown', '↓')
    .replace('ArrowLeft', '←')
    .replace('ArrowRight', '→')
    .replace(/(Key|Digit)([A-Z0-9])$/, '$2')
    .split('+')
    .join(' + ');
}

export type Binding = 'voice' | 'dictation';
export interface VoicePreferences {
  shown: boolean;
  voice: string | null;
  active: boolean;
  dictation: string | null;
  dictationActive: boolean;
  cancel?: string;
  appChoices?: { key: string; heard: string; name: string }[] | null;
}

type Changes = {
  shown?: boolean;
  voice?: string;
  dictation?: string;
  cancel?: string;
  forgetApp?: string;
};
type Bridge = { invoke(command: string, args: Changes): Promise<VoicePreferences> };
export const voiceBridge = (globalThis as { __TAURI_INTERNALS__?: Bridge }).__TAURI_INTERNALS__;

export function activeShortcut(settings: VoicePreferences | undefined, binding: Binding) {
  const active = binding === 'voice' ? settings?.active : settings?.dictationActive;
  return active && settings?.[binding] ? shortcutLabel(settings[binding]) : null;
}

export function cancelShortcutMatches(e: Keys, binding: string) {
  return binding === 'Escape'
    ? e.code === 'Escape' && !e.metaKey && !e.altKey && !e.ctrlKey && !e.shiftKey
    : voiceShortcut(e) === binding;
}
