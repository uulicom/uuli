import type { Os } from '@uuli/platform';
import type { AccessChoice } from '@uuli/contract';

/** Only the app source can contribute foreground time or window titles.
 * The computer inventory by itself has no activity to follow. */
export function linuxDaySource(choice: AccessChoice | null | undefined): 'apps' | 'other' | 'none' {
  const sources = choice?.sources;
  if (sources?.apps === true) return 'apps';
  if (
    sources?.browser === true ||
    sources?.agents === true ||
    (sources?.files === true && choice?.folders?.length)
  )
    return 'other';
  return 'none';
}

/** Windows can note app time even when the user skips chat alerts. */
export function mayNote(choice: AccessChoice | null | undefined, optIn: boolean, os?: Os) {
  if (os === 'win32')
    return (
      optIn === true &&
      (choice?.sources?.apps === true ||
        (choice?.sources?.messages === true && choice.deep?.messages === true))
    );
  if (os === 'linux') return optIn === true && linuxDaySource(choice) !== 'none';
  return (
    optIn === true &&
    (['messages', 'calendar'] as const).some(
      (key) => choice?.sources?.[key] === true && choice.deep?.[key] === true
    )
  );
}
