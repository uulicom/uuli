// The day a line was told, as What you told Uuli shows it and as a learned line's receipt names a
// deleted chat. Plain TypeScript, so the page and the server read one format.

import { dateWords, dayOf } from '@uuli/contract';

/** "24 Nov": the date of an ISO 8601 time on this Mac, in the one date style. */
export const toldDay = (at: string) => dateWords(dayOf(new Date(at)));
