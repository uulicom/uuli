Decision (2027-01-01, product owner): On Windows, team merges in isolated worktrees pause, recover and clean up the way they do on the Mac. This stays experimental.

A conflict uses Git's own paused state: both parents, and each side of every file. The person can keep one side or edit the file. Nothing is committed until every conflict has a choice and the person merges the exact files they reviewed. Any later edit makes that review out of date, and so does a selected worker branch that moved. The commit takes the reviewed contents, file modes and parents, or nothing. Uuli holds Git’s own locks on the selected branches while it saves. It looks once more after the new index is in place and again after the branch moves. If anything changed, it puts both back and asks for another review.

Uuli writes its plan before it moves a file. After an interruption it can resume or undo the merge. If any file was edited since, both wait, and the edit is never overwritten. A file held open or a folder without write access puts the whole merge back.

Choosing a version moves the old file aside and checks it before it goes. A save from another app during the choice wins, and the person is asked again. The replaced file stays next to the checkout, in a folder ending in `.uuli-replaced`, until the checkout is cleaned up. If an app that still had it open saves later, the next review shows that save as a new file. If Uuli stops before it records what a merge left, it works that out again from Git’s own stages.

Cleanup keeps files by default and names edits that exist only in that copy. It refuses while Git holds a lock on the checkout or its branch, or while a merge is paused or interrupted. It holds those locks itself until the files are gone. It moves the folder first and deletes it only if every reviewed file is still the same, including each file inside an ignored folder. It looks at each file again right before deleting it. Windows refuses to move a folder while an app has a file inside it open, so no app can still save into one by then.

Uuli records which lock files it made. It never installs, uses or removes another Git tool’s lock, even one with the same contents.

Why: Windows has no sandbox for Git yet, so Uuli edits a small, checked part of the repository itself. Losing power or meeting a locked file must not cost anyone their work.

Renames are merged as a deletion and an addition. Branches with more than one common ancestor, links, submodules and sparse checkouts are refused.

Code: `packages/platform/src/actions/git-windows-team.ts`, `git-windows-update.ts` and `apps/core/src/lib/server/workflows/merge-review.ts`.
