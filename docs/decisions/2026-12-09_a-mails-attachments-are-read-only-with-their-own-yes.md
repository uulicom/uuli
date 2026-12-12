# A mail's attachments are read only with their own yes

Decision (2026-12-08, @joshxpierce): Uuli reads the text of a mail's PDF and Office attachments only with a switch of their own, "Read attachments", under "Read my mail" in Settings. It is off by default and asked on its own: the yes people gave to Mail was to attachments by name only. This changes the line "Attachments are named, never opened" in `2026-12-07_uuli-reads-mail-with-a-yes.md` and hard rule 2.

Why: testers asked about a receipt or a booking that was only in an attached PDF, and Uuli could only say the file's name.

## What always holds

- Off, the mail reader's output is what it was before the switch: every attachment is named, none is decoded.
- The switch needs Mail. Mail off turns it off, and it stays off until it is turned on again (`nextDeep`).
- Only a PDF, Word (`.docx`), OpenDocument (`.odt`), RTF or Excel (`.xlsx`) file, told by its name and then by its first bytes being that format. Never a picture, never `.doc`, never any other file, whatever its bytes hold.
- Only from the mail's own file (`.emlx`). Never Mail's attachment folder. A file Mail keeps apart from the mail stays named only.
- Text only. A PDF page with no text of its own (a scan) is not read. At most 10 MB a file once decoded, 5 files a mail, and the 25 newest mails with files in one read.
- Never a mail in Junk, Trash, Drafts or Outbox, or one marked deleted: those mails are never read at all.
- From mail that arrives once the switch is on. A mail read before is never opened again for its files.

## How it is kept

- Each file's text is its own event in the log, beside its mail (`kind: 'attachment'`, id `mail:<row>:<n>`), so the door judges it apart: a never-store rule that names a word in the file holds that file, not the mail.
- Then it is kept as passages titled "Attachment to mail from <who>: <name>", guarded as document text is: a secret or a one-time code anywhere holds the whole file, and the scan's rules hold each passage that names what they cover.
- A file is never the user's own words, even on mail they sent. It is always fenced as someone else's.
- Forgetting Mail forgets its files too: they are Mail's events and Mail's passages.

## How it leaves

No new way out. A file's passages reach an AI only as any passage does (hard rule 1), fenced. Code: `packages/funnel/src/mail/`, `apps/core/src/lib/server/sources/mail.ts`, `processors/attachments.ts`.
