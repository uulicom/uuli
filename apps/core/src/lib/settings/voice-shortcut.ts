type Keys = Pick<KeyboardEvent, 'code' | 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey'>;

const modifiers = { Meta: 'Command', Control: 'Control', Alt: 'Alt', Shift: 'Shift' };

// Commit a single modifier on release only if nothing else joined it.
export class ModifierRecorder {
  private pending = '';
  private blocked = false;
  record(e: Keys & Pick<KeyboardEvent, 'key' | 'type'>) {
    const keys = [
      e.ctrlKey && 'Control',
      e.altKey && 'Alt',
      e.shiftKey && 'Shift',
      e.metaKey && 'Command'
    ].filter(Boolean);
    const name = Object.hasOwn(modifiers, e.key)
      ? modifiers[e.key as keyof typeof modifiers]
      : null;
    if (e.type === 'keydown') {
      if (name && keys.length === 1 && !this.blocked && !this.pending) this.pending = e.code;
      else this.blocked = true;
      return null;
    }
    const solo = !this.blocked && !keys.length && this.pending && this.pending === e.code;
    if (!keys.length) {
      this.pending = '';
      this.blocked = false;
    }
    return solo ? name : null;
  }
}

/** Use physical keys so Option does not turn the shortcut into a special character. */
export function voiceShortcut(e: Keys): string | null {
  const fn = /^F(?:[1-9]|1\d|20)$/.test(e.code);
  const supported =
    /^(Key[A-Z]|Digit[0-9]|Space|Arrow(?:Up|Down|Left|Right)|Equal|Minus|BracketRight|BracketLeft|Enter|Quote|Semicolon|Backslash|Comma|Slash|Period|Tab|Backquote|Backspace|Numpad(?:[0-9]|Decimal|Multiply|Add|Divide|Enter|Subtract|Equal)|Insert|Home|PageUp|Delete|End|PageDown)$/;
  if (!fn && (!(e.ctrlKey || e.altKey || e.metaKey) || !supported.test(e.code))) return null;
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
    .replace('BracketLeft', '[')
    .replace('BracketRight', ']')
    .replace('Quote', "'")
    .replace('Backquote', '`')
    .replace('Backslash', '\\')
    .replace('Slash', '/')
    .replace(/Comma$/, ',')
    .replace('Period', '.')
    .replace('Semicolon', ';')
    .replace('PageUp', 'Page Up')
    .replace('PageDown', 'Page Down')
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
  capture?: boolean;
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
