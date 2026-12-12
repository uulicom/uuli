// The processors, in the order they run (commitments read the moments; the calendar ahead is
// written before anything reads it; the full text of every message comes last). The one list: a
// run with part of it would strip message text before a missing reader had read it.
import type { Processor } from '@uuli/contract';
import { writingMessages } from '../writing/corpus.ts';
import { calendarAhead } from './calendar-ahead.ts';
import { commitments } from './commitments.ts';
import { momentVectors } from './moment-vectors.ts';
import { moments } from './moments.ts';
import { passagesOfMessages } from './passages.ts';
import { passagesOfAttachments } from './attachments.ts';
import { people } from './people.ts';
import type { CoreProcessor } from './run.ts';

export const PROCESSORS: (Processor | CoreProcessor)[] = [
  people,
  moments,
  calendarAhead,
  momentVectors,
  commitments,
  writingMessages,
  passagesOfMessages,
  passagesOfAttachments
];
