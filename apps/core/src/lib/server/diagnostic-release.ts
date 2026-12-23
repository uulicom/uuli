import { version } from './diagnostic-events.ts';
// An incident can be exported after an update, or with app.start outside its time range.
declare const __UULI_BUILD__: string | null;
export const releaseInfo = {
  version:
    version.safeParse(process.env.UULI_DIAGNOSTIC_VERSION ?? process.env.UULI_UPDATER).data ?? null,
  build:
    typeof __UULI_BUILD__ === 'string' && /^[0-9a-f]{12}$/.test(__UULI_BUILD__)
      ? __UULI_BUILD__
      : null
};
