Decision (2026-12-27, Josh): Keep Changes beside Chat in the project tab strip. Switch views without losing the draft, selected file, scroll position or unfinished review comment. Toggle with Command Shift D on Mac or Control Shift D elsewhere. Review the working tree, branch or a recorded turn in one place.

A review note quotes only the lines the person picks. Keep the path and excerpt in a labelled data fence and put the note beside it in the existing draft. Sending still takes the normal chat action. No repository change is implied by adding a note.

Show the affected files before reverting a turn. Later edits need a separate acknowledgement and the server checks the preview revision again. Staging, unstaging and discarding are separate file actions on the working tree.

See `apps/core/src/lib/chats/DiffWorkbench.svelte` and `diff-review.ts`.
