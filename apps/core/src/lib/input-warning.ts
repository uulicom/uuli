import type { CredentialMatch } from '@uuli/funnel';

export const REVIEWED_MESSAGE = 'Reviewed message (text omitted)';

export const INPUT_WARNING =
  'This looks like a password, key or access code. Nothing was sent to your AI. Remove the sensitive text and try again.';

export const INPUT_RULES = {
  assignment: 'a password or secret',
  'key-shape': 'a private key or token',
  'random-string': 'a possible secret key',
  'sign-in-code': 'a sign-in code',
  'access-code': 'an access code',
  'key-location': 'a hidden key location'
} satisfies Record<CredentialMatch['rule'], string>;

export type InputHint = {
  rule: CredentialMatch['rule'];
  line: number;
  column: number;
  attachment?: string;
  review?: string;
};

// Never show the response text or any suspected value, even from a different server version.
export async function readInputHint(response: Response): Promise<InputHint | undefined> {
  const { hint } = (await response.json().catch(() => null)) ?? {};
  if (!hint || typeof hint.rule !== 'string' || !Object.hasOwn(INPUT_RULES, hint.rule)) return;
  const { rule, line, column } = hint;
  if (![line, column].every((n) => Number.isSafeInteger(n) && n > 0)) return;
  const marker = hint.attachment;
  if (typeof marker === 'string' && /^\[#(Image|File) [1-9]\d{0,4}\]$/.test(marker))
    return { rule, line, column, attachment: marker };
  if (typeof hint.review === 'string' && /^[a-f0-9]{32}$/.test(hint.review))
    return { rule, line, column, review: hint.review };
  return { rule, line, column };
}

export function reviewInput({ rule, line, column, attachment }: InputHint, field: string) {
  if (attachment) return 'Check ' + attachment + ' for ' + INPUT_RULES[rule] + '.';
  return `Check ${field} at line ${line}, character ${column} for ${INPUT_RULES[rule]}.`;
}

// Server locations for a submission refer to the trimmed text sent by withMarkers.
export function editorHint(text: string, hint: InputHint): InputHint {
  const prefix = text.slice(0, text.length - text.trimStart().length);
  if (!prefix) return hint;
  const lines = prefix.split('\n');
  return {
    ...hint,
    line: hint.line + lines.length - 1,
    column: hint.column + (hint.line === 1 ? Array.from(lines.at(-1)!).length : 0)
  };
}

// The editor uses UTF-16 offsets. Columns in the warning count Unicode code points.
export function inputOffset(text: string, { line, column }: InputHint): number {
  const lines = text.split('\n');
  const before = lines.slice(0, line - 1).reduce((n, s) => n + s.length + 1, 0);
  return (
    before +
    Array.from(lines[line - 1] ?? '')
      .slice(0, column - 1)
      .join('').length
  );
}
