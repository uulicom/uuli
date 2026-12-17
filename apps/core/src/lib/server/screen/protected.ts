import { namesSecret } from '@uuli/funnel';
import type { OnScreen } from './look.ts';

/**
 * Apps whose windows hold other secrets than the ones on screen: Uuli takes no picture of them,
 * whatever is showing, as the app in front or as a window inside a region. The secrets check
 * still covers a password in any other window.
 */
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

/**
 * Whether an app is never pictured: one on the list above, or one the secrets check names by its
 * name or bundle id ("Passwords"), the same check that holds a line (`packages/funnel`).
 */
export const neverPictured = (app: Partial<OnScreen>): boolean =>
  neverLooksAt(app.bundle) || [app.bundle, app.app].some((name) => !!name && namesSecret(name));
