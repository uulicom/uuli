# A named person's newest messages come before their done items

Decision (2026-12-08, @joshxpierce, eval 13 fixes): when a question names a person, recall sends their open list items, then their newest messages, then their done and past items, all before Uuli's own claims.

Why: in eval 13 Jodie's second plan said "Uuli can't find his reply just now" about Matt's "Yep I'll get them". The prompt said "What the question names: 5 of 13 sent (no room)": five of Matt's items, three of them done and one past, took the room, and his messages came after Uuli's claims and were cut.

`walkFrom` in `recall/index.ts` tags each line it finds (`item`, `said`, `closed`, `node`); `recall` orders them. The start's own line and the nodes one hop away still come after Uuli's claims.
