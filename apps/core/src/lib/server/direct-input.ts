import { credentialMatch, type CredentialMatch } from '@uuli/funnel';
import { error } from '@sveltejs/kit';
import { record } from './diagnostics.ts';
import type { Fields } from './diagnostic-events.ts';
import { reviewInput, type InputHint } from '../input-warning.ts';

type Field = Fields<'input.blocked'>['field'];

// Preserve the original editor position when a label and value span whitespace.
function find(text: string): CredentialMatch | undefined {
  const direct = credentialMatch(text);
  if (direct) return direct;
  const flat = text.replace(/\s+/g, ' ');
  if (flat === text) return;
  const match = credentialMatch(flat);
  if (!match) return;
  let index = match.index;
  for (const gap of text.matchAll(/\s+/g)) {
    if (gap.index >= index) break;
    index += gap[0].length - 1;
  }
  return { rule: match.rule, index };
}

export function sensitiveInput(...parts: (string | undefined)[]) {
  return !!find(parts.filter(Boolean).join('\n'));
}

// Only the field and the closed rule name enter diagnostics. Location stays in the editor.
export function inputIssue(field: Field, text: string): InputHint | undefined {
  const match = find(text);
  if (!match) return;
  record('input.blocked', { field, rule: match.rule }, 'warn');
  const lines = text.slice(0, match.index).split(/\r\n?|\n/);
  return { rule: match.rule, line: lines.length, column: Array.from(lines.at(-1)!).length + 1 };
}

export function inputWarning(field: Field, text: string, label: string): string | undefined {
  const hint = inputIssue(field, text);
  if (hint)
    return reviewInput(hint, label) + ' Nothing was sent to your AI. Edit it and try again.';
}

export function refuseInput(hint: InputHint): never {
  error(422, 'Sensitive input', { hint });
}

export function checkInput(field: Field, text: string) {
  const issue = inputIssue(field, text);
  if (issue) refuseInput(issue);
}
