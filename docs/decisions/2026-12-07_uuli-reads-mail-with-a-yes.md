# Uuli reads Mail with a yes

Decision (2026-12-07, @joshxpierce): Uuli reads Apple Mail, on the Mac, behind its own switch, "Mail", selected at first setup and named above “Read my Mac”. This replaces "never Mail" in hard rule 2 and in `2026-11-19_uuli-reads-messages-and-calendar-with-a-yes.md`. Mail alerts in Notification Center are still not read: Mail's own store is.

Why: in eval 8 (7 Dec 2026), testers asked for things that were only in their mail (a course's due date, a receipt, a friend's tip). Uuli could not find them, and said so. Mail is where much of a person's life is written down.

## The switch

- `DeepChoice.mail`, with its own Settings row ("Read my mail"), its own row on the access screen and its own row in "What Uuli has read" (scan kind `mail`), with its own Forget.
- The one line on what Uuli cannot see (`lib/cannot-see.ts`) follows the switch, in Settings under "What Uuli has read", on the reveal and in a chat's rules (2026-12-08, eval 9: four testers saw "Mail: 8 things" above "Uuli does not read your Mail"). On: Uuli reads Apple Mail, not other mail apps or webmail. Off: it does not read Mail while the switch is off, and, when mail read before is still kept, that it keeps it until forgotten. A PC says it does not read email.
- A new setup selects Mail. The user can turn it off in “Choose what it reads”. Existing setups keep their choice.
- Needs Full Disk Access, like Messages. Refused, the scan says "Needs Full Disk Access to read Mail" and the read names Mail as missed.
- Turned on for the first time, it reads the last 90 days once, then keeps up every sweep. Turned off and on again, the time it was off is never read.

## What is read

- Headers from Mail's own index (`~/Library/Mail/V<n>/MailData/Envelope Index`), opened read-only with its WAL: sender, subject, date, mailbox, recipients of mail the user sent, and whether a received mail had them on its To line, only copied them or reached them through a list or Bcc (2026-12-08: `2026-12-08_a-mail-asks-you-only-when-it-is-to-you.md`).
- Each mail's text from its `.emlx` file: the plain text part, else the HTML part as text; quoted replies, forwarded headers and the signature trimmed; at most 8,000 characters.
- Attachments are named. Their text is read only with "Read attachments" on, a switch of its own under Mail (`2026-12-09_a-mails-attachments-are-read-only-with-their-own-yes.md`).
- Never Junk, Trash, Drafts or Outbox, and never a mail marked deleted.
- A mail sent to a list or by an automated sender (List-Unsubscribe, List-Id, Precedence, Auto-Submitted) is marked bulk: it names no person and never becomes an ask or a promise.
- A mail asks something of the user only when it is on their To line from someone they deal with, or names them (2026-12-08, same file).
- The user's own sent mail is theirs: it is in Sent, or from an address that sent mail in Sent.

## How it is kept

- Each mail is a message in the log (`mail:<row>`, app Mail), so it goes where messages go: a passage (source `mail`, titled "Mail from <who>: <subject>"), the day, the list, the people a person writes from, and with "Let my AI study how I write" on, the user's own sent mail into the writing study (source `mail`).
- Guarded first, subject and attachment names with the text: never what a never-store rule names, a secret or a one-time code. Sign-in codes come by mail often.
- The list reads a mail as one line: its subject and the sentences that ask something or set a time (`watch/mail-line.ts`). Without that, "a lively session tonight" made "tonight" the due date of the homework below it.

## How it leaves

- No new way out. A mail reaches an AI only as other kept text does (hard rule 1): the passages a chat, the panel, Make something or the reveal draws for its question, and the MCP server's search and `read_text` with "Let my AI read the full text" on. Other people's words are always fenced, and a mail shaped like an attack on an AI stays on the Mac (`aimedAtAi`).
- With "Let Uuli open files when you ask" on and Mail on, a chat has `search_mail(words, from, since)`: kept mail by words (subject and text), sender and date, at most 20, each answer its own gate, fenced, and its own row in "What left this Mac" (`live:search_mail`), written first. It reads what Uuli keeps, never Mail's folder: `~/Library` stays out of a chat's reach.

## Not done now

- Replying by mail. A reply to a mail is a draft to copy; Uuli sends only through Messages, as before.
- Mail in Exchange's or Gmail's own apps, or webmail: only Apple Mail's store is read.
