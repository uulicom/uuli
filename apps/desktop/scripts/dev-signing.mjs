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

export function buildOnly(args) {
  if (!args.length) return false;
  if (args.length === 1 && args[0] === '--build-only') return true;
  throw new Error('Use dev:build to verify Uuli Dev or dev:install to replace it.');
}

// pgrep exits with 1 only when it found no matching process.
export function requireDevClosed({ status, error }) {
  if (error) throw error;
  if (status === 0)
    throw new Error(
      'Quit Uuli Dev and any Fresh Start windows before installing. Wait for active chats and previews to finish. To build and verify while Dev runs, use npm run dev:build -w @uuli/desktop.'
    );
  if (status !== 1)
    throw new Error('Could not check whether Uuli Dev is running. Installation stopped.');
}
