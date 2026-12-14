import { readFileSync } from 'node:fs';

// A local preference contains only the public certificate fingerprint. If a
// configured identity goes missing, keep the working app and its permissions.
export function devIdentity(override, file, identities) {
  let value = override?.trim();
  if (!value) {
    try {
      value = readFileSync(file, 'utf8').trim();
    } catch (error) {
      if (error.code === 'ENOENT') return '-';
      throw error;
    }
  }
  if (value === '-') return value;
  const requested = value.toUpperCase();
  const available = [
    ...identities().matchAll(/^\s*\d+\) ([A-F0-9]{40}) "(Apple Development: [^"]+)"\s*$/gim)
  ];
  const matches = available.filter(
    ([, fingerprint, name]) => fingerprint.toUpperCase() === requested || name === value
  );
  if (matches.length !== 1) {
    throw new Error(
      'Choose one valid Apple Development certificate for Uuli Dev. Check UULI_DEV_SIGNING_IDENTITY or ' +
        file
    );
  }
  return matches[0][1];
}
