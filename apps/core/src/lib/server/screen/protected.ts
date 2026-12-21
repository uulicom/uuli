import type { OnScreen } from './look.ts';

// Exclude known credential managers and System Settings by bundle ID.
const NEVER_LOOK = [
  /^com\.apple\.keychainaccess$/i,
  /^com\.apple\.Passwords$/i,
  /^com\.1password\./i,
  /^com\.agilebits\./i,
  /^com\.bitwarden\./i,
  /^com\.lastpass\./i,
  /^com\.dashlane\./i,
  /^org\.keepassxc\./i,
  /^com\.apple\.systempreferences$/i
];

export const neverLooksAt = (bundle: string | undefined): boolean =>
  !!bundle && NEVER_LOOK.some((p) => p.test(bundle));

export const neverPictured = (app: Partial<OnScreen>): boolean => neverLooksAt(app.bundle);
