# docs/decisions

One ruling per file. Decisions live here and nowhere else (root hard rule 13).

- Name: `YYYY-MM-DD_<plain-words-name>.md`, dated the day it was decided.
- Open with the ruling (`Decision (date, who): ...`), then why, briefly. At most one line of code pointers.
- To change a ruling, rewrite its file or replace it with a new one. Delete what is replaced, then repoint every reference (`git grep <file name>`) in the same change.
- A new decision is a new file. Never append yours to another decision, and never keep an index of them.
