// The one home of the rule that Uuli never says an em-dash. `callAi` applies it to every answer an
// AI gives and to each event it streams on the way, so no caller scrubs its own.

/**
 * An em-dash, `/g`: use only with `match` or `replace`, never `.test()` (its `lastIndex` carries
 * over). For yes or no use `text.includes('\u2014')`.
 */
export const EM_DASH = /\u2014/g;

/** One or more em-dashes with the spaces and tabs around them, never a line break. */
const DASH_WITH_SPACES = new RegExp(`[ \\t]*(?:${EM_DASH.source})+[ \\t]*`, 'g');

/**
 * Each em-dash and its spaces made ", "; at a line's start or end it just goes. En-dashes stay
 * ("9\u201312" needs its dash).
 */
export function noDash(text: string): string {
  return text.replace(DASH_WITH_SPACES, (dash: string, at: number) => {
    const end = at + dash.length;
    const edge = at === 0 || text[at - 1] === '\n' || end === text.length || text[end] === '\n';
    return edge ? '' : ', ';
  });
}

/** Every string in a value with no em-dash, at any depth: an AI's answer, text or structured. */
export function noDashIn<T>(value: T): T {
  // Only strings change, so the value keeps the shape its type says it has.
  if (typeof value === 'string') return noDash(value) as T;
  if (Array.isArray(value)) return value.map((v: unknown) => noDashIn(v)) as T;
  if (value !== null && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, noDashIn(v)])) as T;
  return value;
}

/** The spaces and dashes a piece of text may end on: what follows them decides what they become. */
const OPEN_END = new RegExp(`[ \\t]*(?:${EM_DASH.source}[ \\t]*)*$`);

/**
 * `noDash` for a text that arrives in pieces, one function per text: the output matches `noDash`
 * of the whole. Trailing spaces and dashes are held until the next piece shows what follows.
 */
export function noDashStream(): (piece: string) => string {
  let held = '';
  let midLine = false;
  return (piece) => {
    const text = held + piece;
    // Always matches, if only the empty end.
    const end = (OPEN_END.exec(text) as RegExpExecArray).index;
    held = text.slice(end);
    // One character stands for what came before this piece: a line already begun, or none, so a
    // dash at the piece's start reads as it does in the whole text.
    const out = noDash((midLine ? '.' : '\n') + text.slice(0, end)).slice(1);
    if (out !== '') midLine = !out.endsWith('\n');
    return out;
  };
}
