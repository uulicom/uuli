import type { Os } from '@uuli/platform';
import type { AccessChoice } from '@uuli/contract';
/** Windows can note app time even when the user skips chat alerts. */
export function mayNote(choice: AccessChoice | null | undefined, optIn: boolean, os?: Os) {
  if (os === 'win32')
    return (
      optIn === true &&
      (choice?.sources?.apps === true ||
        (choice?.sources?.messages === true && choice.deep?.messages === true))
    );
  return (
    optIn === true &&
    (['messages', 'calendar'] as const).some(
      (key) => choice?.sources?.[key] === true && choice.deep?.[key] === true
    )
  );
}
