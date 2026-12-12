# A Keynote deck is not a key

Decision (2026-12-09, @joshxpierce, round 2 part two, Shape O): wherever a chat reaches a file (list, search, read, move), a key file is judged by the funnel's one rule with the file's size. A `.key` under 16 KB is a key and is refused, a move included. A `.key` of 16 KB or more is a Keynote deck, listed, found and moved like any other file. Every other key or secrets name is refused at any size, as before.

Why: the funnel's rule already knew Keynote, and the scan and Organize passed the size. A chat's tools judged by name alone, so a slide deck was refused twice and hidden from file search.

## What holds

1. `refusalOf` reads the size of a file that is there. A place that does not exist yet is judged by the size of the file on its way there (`check(path, access, bytes)`), and with no size given it is judged as a key.
2. The funnel's rule (`credentialName` in `guard.ts`) is not changed.

Code: `apps/core/src/lib/server/live/scope.ts`. Tests: `apps/core/test/key-file.property.test.ts`.
