import type { AccessChoice } from '@uuli/contract';
/** Both the source and its content permission must survive the final review. */
export function mayNote(choice: AccessChoice | null | undefined, optIn: boolean) {
  return (
    optIn === true &&
    (['messages', 'calendar'] as const).some(
      (key) => choice?.sources?.[key] === true && choice.deep?.[key] === true
    )
  );
}
