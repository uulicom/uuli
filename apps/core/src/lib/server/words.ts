// What the server says and asks its AI in this computer's own words ("this Mac", "this PC",
// "Move to Trash", "Move to Recycle Bin"). The words come from the table the UI reads
// (`lib/platform.ts`), so a message from the server and the screen around it never disagree.
import { machine } from '@uuli/platform';
import { wordsFor, type Words } from '../platform.ts';

/** This computer's words, decided once at start. */
export const here: Words = wordsFor(machine);

/** Shared heading for a live read and its citation. */
export const READ_HERE = `Read just now, on this ${here.computer}`;
