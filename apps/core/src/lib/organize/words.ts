// The words the Organize page uses for files it left alone, in this computer's own words. Pure,
// so the tests run them with plain Node; `client.ts` and the page pass in the computer's words.
import type { Words } from '#lib/platform.ts';
import type { PlanView, SkippedFile } from './types.ts';

/** Why a file stayed, in the computer's own words. */
export const why = (w: Words): Record<SkippedFile['reason'], string> => ({
  missing: 'no longer there',
  changed: 'changed since Uuli looked',
  cloud: `only in ${w.cloud}`,
  unchecked: `not checked for files kept only in ${w.cloud}`,
  open: 'open in an app',
  locked: `locked in ${w.fileManager}`,
  failed: `${w.fileManager} or ${w.system} said no`,
  outside: 'outside your picked folders'
});

/** The page's line about files that live only in the cloud and were left alone. */
export const cloudNote = (n: number, w: Words): string =>
  `${n} files that live only in ${w.cloud} were left alone.`;

/** The page's line when the check for cloud-only files could not run, so no file was moved. */
export const uncheckedNote = (n: number, w: Words): string =>
  `${n} files were left alone because Uuli could not check which are kept only in ${w.cloud}.`;

/**
 * The page's line about files too new to suggest moving (`MIN_AGE_DAYS` in the plan, 30 days).
 * Said on "Nothing to tidy" too, so a Downloads folder with new files in it is never called tidy
 * with no word why (a blind run, 8 Dec 2026).
 */
export const recentNote = (n: number): string =>
  `${n} ${n === 1 ? 'file' : 'files'} newer than 30 days left alone. Uuli suggests moving a file only once it is a month old.`;

/** Every line about files left alone, as one. Empty when none were. */
export const skippedNote = (s: PlanView['skipped'], w: Words): string =>
  [
    s.recent ? recentNote(s.recent) : '',
    s.cloud ? cloudNote(s.cloud, w) : '',
    s.unchecked ? uncheckedNote(s.unchecked, w) : ''
  ]
    .filter(Boolean)
    .join(' ');
