// Let the IME finish selecting a candidate before treating Enter or Escape
// as HUD shortcuts. WebKit can report 229 even when isComposing is false.
export function composing(event: Pick<KeyboardEvent, 'isComposing' | 'keyCode'>) {
  return event.isComposing || event.keyCode === 229;
}

// A forwarded key can carry a complete emoji instead of an IME commit.
// Only handle that case. Normal typing, paste and composition stay native.
export function emojiKey(
  event: Pick<
    KeyboardEvent,
    | 'key'
    | 'keyCode'
    | 'isComposing'
    | 'ctrlKey'
    | 'metaKey'
    | 'altKey'
    | 'defaultPrevented'
    | 'cancelable'
  >
) {
  if (
    event.defaultPrevented ||
    !event.cancelable ||
    composing(event) ||
    event.ctrlKey ||
    event.metaKey ||
    event.altKey ||
    !/\p{Emoji_Presentation}|\uFE0F/u.test(event.key)
  )
    return false;
  return true;
}

export function insertEmoji(field: HTMLTextAreaElement, event: KeyboardEvent) {
  if (!emojiKey(event)) return;
  event.preventDefault();
  field.setRangeText(event.key, field.selectionStart, field.selectionEnd, 'end');
  field.dispatchEvent(
    new InputEvent('input', { bubbles: true, inputType: 'insertText', data: event.key })
  );
}
