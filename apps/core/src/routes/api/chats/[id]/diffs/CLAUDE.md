# Chat changes

GET lists 100 files from the requested offset. Repeat the optional focus path to keep that file first across pages. A path and its revision return the reviewed file details. POST takes the working file's path, revision and one action from Stage, Unstage and Discard. See `lib/server/live/checkpoint-review.ts`.
