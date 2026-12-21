# Continue the pending task after an approval

An approval on a completed answer may change what the next provider turn can do. Offer the user a choice to continue immediately or save just the grant. A decline, an optional learning preference or a failed install never starts work.

The server owns the update text. Claim the latest successful answer under the chat insert lock before starting a turn. Reuse normal history and provider thread checks, with a short outcome as the next instruction. Keep the original answer and its receipts. Do not insert another user message or repeat a completed action. A newer message or a busy chat wins over a late grant.
