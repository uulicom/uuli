# A mail asks you only when it is to you

Decision (2026-12-08, @joshxpierce, round 11): a mail asks something of the user only when it is on their To line and from someone they deal with, or names them plainly. A group or list mail from someone they do not know is never an ask. "Not for me" holds everywhere a plan or a chat reads from. This adds to `2026-12-07_uuli-reads-mail-with-a-yes.md`.

Why: in eval 9 (7 Dec 2026), nine of ten testers found a stranger's evening-class homework on Home, on Your list and in their week plans. The list took any mail with a due date and "please" as a request, whoever it was to. Noor waved it off as "Not for me", and her weekend plan still put it on Sunday at 7 PM: Coming up read the mail again as a message naming a day.

## How a mail reached the user

- The mail reader reads each received mail's recipients from Mail's index (`howAddressed` in `packages/funnel/src/mail/read.ts`): `addressed` is `to` when one of the user's own addresses is on the To line, `cc` when only copied, `none` when on neither (a Bcc, a class or club list address). `group` is on when it also went to anyone else. The user's own addresses are those they sent from; with none known, a mail with a To line counts as on theirs, to a group when it names more than one.
- `contact` marks a sender Contacts knows.
- Both ride on the message's log event, so the list and recall read them later.

## When a mail is an ask

With no AI, `aimOf` in `watch/extract.ts`, for a received mail; with the sorter, its `for`, from the header that says the user is only copied (`2026-12-09_the-list-reads-no-words-without-your-ai.md`):

1. It names the user by a stored name: it is for them, from anyone, To or Cc.
2. Only copied, or not on the To line: no ask (aim `none`).
3. From someone they do not deal with: no ask. They deal with a sender Contacts knows or one they have written to (`dealtWith` in `processors/commitments.ts`: a line of theirs in the same conversation).
4. Otherwise it asks as a direct message does.

Aim `none` drops an ask or a support line. A date in a stranger's mail can still be a plan, heard once, from the user's AI.

## "Not for me" holds

`recall/not-theirs.ts` gives the messages not the user's to act on: the evidence of every item waved off as "Not for me" (read through the truth layer, so a later word that reopens it counts), and every mail with `addressed` `cc` or `none`.

- Coming up never offers them as a message naming a day in the time asked about, so a plan never schedules them.
- A word-for-word passage of one still comes when the question is about it, with why in its head ("they said this is not for them: never plan on it or put it on their list"), so the next chat knows.
- The list and Home read the item itself, which is closed.

## The fixture

Every persona used to get the same default mail, the stranger's homework among it, addressed To the persona alone. Each persona file now names its own mail (`tools/persona-env/personas/*.json`, `blind-personas/*.json`): a shop's receipt, a newsletter, a mail from one of their people and their reply. Five (Noor, Theo, Bron, Callum, Marcus) also get one honest group mail from a stranger with a due date, sent to a club or list address; Priya and Fatou get one that only copies them. `defaultMail` in `build.ts` sends its homework to the class list.

## Not done now

- A one-to-one mail from a stranger with no date is no ask either; there is no "worth a look" shelf for it yet.
- Mail read before this change carries no `addressed`: it counts as on the To line, and only the sender check applies until it is read again.
