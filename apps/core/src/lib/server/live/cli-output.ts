import { credentialMatch } from '@uuli/funnel';
import { developerSensitive, sensitiveInput } from '../direct-input.ts';
import { credentialOutput } from '../credential-output.ts';
import type { BoxResult } from './box.ts';
import { withoutSecrets } from './lines.ts';

// Classify before masking. Even a module name can cause the entire error line to be withheld.
export function commandStatus(run: Pick<BoxResult, 'code' | 'signal' | 'timedOut' | 'out'>) {
  if (run.timedOut) return 'The connected CLI timed out.';
  if (run.signal) return 'The connected CLI was interrupted.';
  if (run.code === 0) return 'Connected command completed.';
  if (/\b(?:EPERM|EACCES)\b[^\n]*\b(?:open|stat|lstat|scandir|readlink|access)\b/i.test(run.out))
    return 'The CLI reported a file permission error. Check sandbox access and installed dependencies before retrying. Keep the saved connection.';
  if (/\b(?:ERR_)?MODULE_NOT_FOUND\b/.test(run.out))
    return 'The CLI could not load a module. Check the installed dependencies. Keep the saved connection.';
  return 'Connected command failed.';
}

const privateField =
  /(?:token|secret|password|authorization|cookie|private.?key|api.?key|credential|passphrase)/i;
const idField = (key: string) =>
  !privateField.test(key) &&
  (/^(?:id|[a-z][a-z0-9_-]*[_-]id)$/i.test(key) || /^[a-z][a-zA-Z0-9]*(?:Id|ID)$/.test(key));

// Only the random-string heuristic can mistake a generated resource slug for a secret.
// A recognized key, assignment, saved value or sign-in code must still be protected.
function resourceSlug(key: string, value: unknown) {
  return (
    typeof value === 'string' &&
    idField(key) &&
    /^[a-z]{2,16}(?:-[a-z]{2,16}){1,3}-[0-9]{6,10}$/.test(value) &&
    credentialMatch(value)?.rule === 'random-string'
  );
}

// Check the ID value separately from its parameter name. Pass the original argv to the tool.
export function sensitiveCliArgs(args: string[]) {
  const scan = args.map((arg, i) => {
    const previous = args[i - 1];
    if (previous?.startsWith('--') && resourceSlug(previous.slice(2), arg)) return '[id]';
    return arg.replace(
      /(^|[?&])(--?)?([a-zA-Z][a-zA-Z0-9_-]*)=([a-zA-Z0-9_-]+)(?=&|$)/g,
      (part, prefix, flag, key, value) =>
        idField(key)
          ? prefix + (flag ?? '') + key + ': ' + (resourceSlug(key, value) ? '[id]' : value)
          : part
    );
  });
  return sensitiveInput(...scan);
}

// Never return a partial secret or a token-shaped field from a connected command.
export function filteredOutput(
  raw: string,
  values: string[],
  complete: boolean | 'developer-error' = false
) {
  const hidden = '[private]';
  if (
    !values.some(Boolean) ||
    raw.length > (complete ? 256 * 1024 : 12000) ||
    raw.includes('-----BEGIN')
  )
    return hidden;
  const { mask, contains } = credentialOutput(values);
  const developer = complete === 'developer-error';
  const unsafe = (text: string) =>
    /-----BEGIN|[\p{Cf}\p{Cs}]/u.test(text) ||
    (developer ? developerSensitive(text) : sensitiveInput(text));
  const cleanValue = (value: string) => {
    if (!developer) return mask(value);
    // Strip terminal colour before a second pass so a split value cannot
    // reappear. Keep useful error text around unrelated opaque strings.
    const plain = mask(
      mask(value)
        .replace(/\x1b\[[0-9;]*m/g, '')
        .replace(/\r\n?/g, '\n')
        // A bracketed service error number can resemble a passcode.
        .replace(/\[code:\s*\d{4,8}\]/gi, hidden)
    );
    return plain.replace(/[A-Za-z0-9+/=_-]{24,}/g, (part) =>
      credentialMatch(part)?.rule === 'random-string' ? hidden : part
    );
  };
  try {
    const parsed = JSON.parse(raw, (key, value) => {
      const metadata =
        (typeof value === 'number' && /^(?:input_?|output_?)?token_?count$/i.test(key)) ||
        (typeof value === 'boolean' && /^(?:password_?reset|token_?auth)_?enabled$/i.test(key));
      if (
        (!metadata && privateField.test(key)) ||
        contains(key) ||
        unsafe(key) ||
        (developer && sensitiveInput(key))
      )
        return undefined;
      if (typeof value !== 'string') return value;
      const clean = resourceSlug(key, value) ? mask(value) : cleanValue(value);
      return unsafe(clean) && !resourceSlug(key, clean) ? hidden : clean;
    });
    // Also check the complete document for combinations of fields that reveal a secret.
    const check = JSON.stringify(parsed, (k, v) => (resourceSlug(k, v) ? '[id]' : v));
    if (!check || unsafe(check)) return hidden;
    const result = mask(JSON.stringify(parsed));
    return contains(result) ? hidden : result;
  } catch {
    if (developer) {
      let nextPrivate = false;
      const result = cleanValue(raw)
        .split('\n')
        .map((line) => {
          if (!line.trim()) return '';
          const omit =
            nextPrivate ||
            privateField.test(line) ||
            unsafe(line) ||
            /[\p{Cc}]/u.test(line.replace(/\t/g, ''));
          nextPrivate = privateField.test(line) && /[:=]\s*$/.test(line);
          return omit ? hidden : line;
        })
        .join('\n');
      return contains(result) || unsafe(result) ? hidden : result;
    }
    const text = mask(raw)
      .split('\n')
      .map((line) => (privateField.test(line) ? hidden : line))
      .join('\n');
    if (unsafe(text)) return hidden;
    const result = withoutSecrets(text.split('\n')).lines.join('\n');
    return contains(result) ? hidden : result;
  }
}
