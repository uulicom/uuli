// Only an entire spoken request qualifies. Never take a target from a picture,
// the assistant's answer, typed text or ordinary Dictation.
const direct =
  /^((?:open(?: up)?|launch|start|switch to|go to|jump to|activate|bring up|pull up|take me to) )(.+)$/i;
const front = /^(bring |pull )(.+?)( (?:to the (?:front|foreground)|forward|up))$/i;
const lead =
  /^(?:(?:hey )?(?:uuli|ooli)[, ]+)?(?:(?:can|could|would|will) (?:you|we) |let['’]s |i(?: want you to|['’]d like you to) )?(?:please[, ]+)?/i;

// Recognize only a placement of the very app being opened. Never split an
// arbitrary instruction into commands or pass the window position to Decima.
const openPosition =
  /^(.+?)(?: (?:here|on this (?:screen|display|monitor)))?(?:[.,]? (?:and |then |and then )?(?:move|put|place|snap|tile) it)?[.,]? (?:in|on|to|into|at) (?:the )?((?:(?:top|bottom|upper|lower)[ -])?(?:left|right)|top|bottom)(?:[ -]hand)?(?: side| corner| half| quarter)?$/i;
const openHere = /^(.+?) (?:here|on this (?:screen|display|monitor))$/i;

function position(words: string) {
  return words.toLowerCase().replace('upper', 'top').replace('lower', 'bottom').replace(' ', '-');
}

export function launchRequest(text: string) {
  if (text.length > 180 || /[\r\n]/.test(text)) return null;
  const words = text
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[.!?]+$/, '')
    .replace(/(?:,? (?:for me|please|now)){1,3}$/i, '');
  const prefix = words.match(lead)![0];
  const ask = words.slice(prefix.length);
  const match = ask.match(direct) ?? ask.match(front);
  if (!match) return null;
  // A file, a chat or a request to find content still belongs to Ask Uuli.
  if (
    /^(?:a |an |my (?:last|recent|latest|next) |the (?:last|recent|latest|next) )/i.test(match[2])
  )
    return null;
  const placed = !match[3] ? (match[2].match(openPosition) ?? match[2].match(openHere)) : null;
  const placement = placed ? position(placed[2] ?? 'here') : undefined;
  const spoken = (placed?.[1] ?? match[2])
    .replace(/^(?:the |my )/i, '')
    .replace(/ app$/i, '')
    .trim();
  // Speech recognition sometimes inserts a pause or "and" inside a name.
  // Ask before learning a joined name. Never execute a second instruction.
  const pair = spoken.match(/^([\p{L}\p{N}]+)(?:, | and )([\p{L}\p{N}]+)$/iu);
  if (
    pair &&
    (placed ||
      /\b(open|close|send|reply|write|compose|launch|move|delete|quit|hide|start|stop|minimize|maximize)\b/i.test(
        spoken
      ))
  )
    return null;
  const name = pair ? pair[1] + ' ' + pair[2] : spoken;
  if (
    !/^[\p{L}\p{N}][\p{L}\p{N} +.&'’-]{0,63}$/u.test(name) ||
    name.includes('..') ||
    /\.[a-z]{2,}$/i.test(name) ||
    name.split(' ').length > 6 ||
    /^(?:link|(?:a|the|my|this|that) link)$/i.test(name) ||
    /\b(?:and|then|or|but|if|not|never|don['’]?t|instead|without|unless|except|why|how|when|where|what|with|from|in|on|at|for|to|this|that|it|them|here|file|folder|website|url|tab)\b/i.test(
      name
    )
  )
    return null;
  // Test intent separately from the installed name. Only macOS resolves that name.
  return {
    name,
    ...(pair ? { suggestOnly: true, heard: spoken } : {}),
    ...(placement ? { placement } : {}),
    intent: prefix + match[1] + 'the app' + (match[3] ?? '')
  };
}

export function launchDecision(score: number | null) {
  return score === null
    ? 'unavailable'
    : Number.isFinite(score) && score >= 0.8 && score <= 1
      ? 'open'
      : 'uncertain';
}

export const windowLabels = {
  minimize: 'Minimized',
  'minimize-all': 'Minimized windows',
  maximize: 'Maximized',
  left: 'Moved left',
  right: 'Moved right',
  top: 'Moved to the top',
  bottom: 'Moved to the bottom',
  'top-left': 'Moved to the top left',
  'top-right': 'Moved to the top right',
  'bottom-left': 'Moved to the bottom left',
  'bottom-right': 'Moved to the bottom right',
  close: 'Close requested',
  quit: 'Quit requested',
  hide: 'Hidden'
};
export type WindowAction = keyof typeof windowLabels;

const focused =
  /^(?:this|that|it|(?:this|that|the|my|the current|the active|the front) (?:window|app))$/i;
const place =
  /^(?:move|snap|tile|put|place|shift|dock) (.+?) (?:over )?(?:(?:to|on|into|in) )?(?:the )?((?:(?:top|bottom|upper|lower)[ -])?(?:left|right)|top|bottom)(?:[ -]hand)?(?: (?:side|corner|half|quarter))?(?: of (?:the|my|this) (?:display|screen|desktop))?$/i;
const simple = /^(minimi[sz]e|maximi[sz]e|close|hide|quit) (.+)$/i;

// An exact spoken window command is already unambiguous. Decima's question
// about opening an app would reject these. The shell verifies the actual target.
export function windowRequest(text: string): { action: WindowAction; name: string } | null {
  if (text.length > 180 || /[\r\n]/.test(text)) return null;
  const ask = text
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[.!?]+$/, '')
    .replace(/(?:,? (?:for me|please|now)){1,3}$/i, '')
    .replace(lead, '');
  if (
    /^minimi[sz]e (?:all(?: (?:of )?(?:my |the )?(?:open )?(?:windows|apps|applications))?|every (?:open )?window|everything)$/i.test(
      ask
    )
  )
    return { action: 'minimize-all', name: '' };
  const move = ask.match(place);
  const command = ask.match(simple);
  if (!move && !command) return null;
  const target = move ? move[1] : command![2];
  const action = move ? position(move[2]) : command![1].toLowerCase().replace('ise', 'ize');
  if (!Object.hasOwn(windowLabels, action)) return null;
  if ((action === 'quit' || action === 'hide') && /\bwindow$/i.test(target)) return null;
  if (focused.test(target)) return { action: action as WindowAction, name: '' };
  const label = action === 'close' ? target.replace(/ window$/i, '') : target;
  if (
    /\b(?:all|every|other|both|everything|anything|nothing|us|me|window|windows|tabs|document|page|conversation|chat|account)\b/i.test(
      label
    )
  )
    return null;
  // Reuse only the app name syntax, never an additional placement.
  const named = launchRequest('Open ' + label);
  return named && !named.placement && !named.suggestOnly
    ? { action: action as WindowAction, name: named.name }
    : null;
}
