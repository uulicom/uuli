# After someone else's words, changes wait by default

Decision (2026-12-10, @joshxpierce, after a prompt-injection audit): once a line that is not the user's own has reached their AI in a chat, the turn is tainted. In a tainted turn every change to the list, a rule, the calendar, a file or a commit waits on a card the user clicks, and a page the user did not give waits on a card showing its whole address. An install always waits on its card. Code decides this from where each line came from, never from what it says.

Why: the consent gate acted when the AI's `because` held any words the user typed, in order. One word such as "the" was enough, and the AI writes `because`. So a line planted in a message, a mail, a file or a page could make the AI change things "because the user asked". Holding back only changes that share more, and only after this turn's tool lines, missed the rest: chat history, background lines, and the user's own AI tools.

## What taints a turn

- A tool line with someone else's words: fenced words not marked as the user's, or a passage not their own (a message, a mail, a page, a file, a repo's history, a command's or an install's output, Uuli's answer in another chat). Their own rules, an item title they wrote, and Uuli's own lines about a change it made or offered do not count.
- The same kinds of line in the prompt: recall's lines, and lines from their other chats that include one of Uuli's answers.
- An earlier answer in the same chat that was tainted. It is kept on the answer (`chat_messages.others_read`), so the chat stays tainted.
- A tool of the user's own connected AI that ran in the chat. Uuli cannot see what it gave back, so it counts as someone else's words.

What the user types this turn is theirs. Words they put in quotation marks are still not theirs for `because`, as before.

## What waits

For an explicitly approved folder, see `2026-12-17_automatic-saving-in-approved-folders.md` for the exception for requested document creates and edits.

- A change to the list, a rule, the calendar, a file or a commit: offered on its usual card (Move, Join or Do it; Keep it private; Yes; Apply; Commit). A note, a relation, a style, a bucket's use and a forget keep what the user told, rest on `because`, and have Undo under their line. They have no card to wait on, so they are not held by the taint.
- A work session's ordinary edits still apply at once: the session is the user's own yes for that folder, with its snapshot and Undo. A file that runs or configures a tool waits for Apply even in a session (below).
- An install never acts from words, tainted or not: an install script runs as the user, outside the box, and Uninstall cannot undo what it did. Only Install on the card runs it.
- `read_page`, tainted: a page the user typed this turn (the whole address, as typed), a `passage:` id Uuli keeps, or a page read from the Mac in the last week goes on. Any other address waits on a card under the user's line with the whole address, Read it and Not now. Read it reads the page then and keeps it for a week, so the next answer reads it from the Mac. An address the AI made up could carry what it read to any site, in its path, query or host.

## A stricter `because`, even untainted

`because` must hold at least three words of what the user typed, one of them four letters or more (or one letter of a script written without spaces), with at least one outside quotation marks. When they typed fewer than three words, it must hold all of them: "yes" and "do it" still count. This is counted by shape, never read against a word list. The taint rule is the main defence; this only stops a single common word from passing as an ask.

## Files that run or configure tools

These wait for Apply in a work session too, and a move into or out of them waits as an edit does: a package's scripts or dependencies, a file that runs (`build.rs`, `setup.py`, `conftest.py`, scripts, a Makefile), an AI instruction file or an AI app's folder (`.claude`, `.cursor` and the like), a folder a tool obeys at any depth (`.git`, `.githooks`, `.husky`, `.vscode`, `.idea`, `.zed`, `.devcontainer`, `.circleci`, `.github/workflows`), and git and package manager settings (`.gitattributes`, `.gitmodules`, `.yarnrc.yml`, `.pnpmfile.cjs`, `.npmrc`). A `.git` folder at any depth and in any case is never written at all.

## The user's own AI tools

A "Allow in this chat" yes for one of the user's own AI tools lapses when someone else's words enter the chat after it, or when a call names a target its card did not show. A target is the value of a field whose name says who or where (to, cc, recipient, channel, url, path and the like), and any email address or web host in the input. The tool's own run does not lapse its own yes. See `2026-12-10_your-ais-tools-ask-you-first.md`.

## Not chosen

- Reading the words for instructions ("ignore previous", "send to"): a word list loses to the next wording, and the owner's rule is that the AI decides and code guards.
- Taint only for changes that share more: a planted line can do harm with any change.

Code: `apps/core/src/lib/server/live/taint.ts`, `live/consent.ts` (`foundIn`, `WAITS_AFTER_OTHERS`), `ask.ts` (`othersBefore`, `chatTaintedBefore`), `live/pages.ts` (`pageWait`, `pressPage`), `live/write-scope.ts` (`secondLook`), `ai/permits.ts`; tests `apps/core/test/consent.property.test.ts`, `live-writes.test.ts`, `live-pages.test.ts`, `calendar-changes.test.ts`, `installs.test.ts`, `permits.test.ts`, `live-chat.test.ts`.
