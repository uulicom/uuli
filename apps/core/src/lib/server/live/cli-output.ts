import { credentialOutput } from '../credential-output.ts';
import type { BoxResult } from './box.ts';

// Classify errors before replacing injected values.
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

export function filteredOutput(raw: string, values: string[], start = 0) {
  const masker = credentialOutput(values);
  return masker.mask(raw, start);
}
