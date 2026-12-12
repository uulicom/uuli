# Topics start off, so Uuli can help

Decision (2026-12-06, @joshxpierce: "This information needs to be available or this system doesn't work"): the built-in topics in Settings (Health, Children, Money, Relationships, Where you live and the rest) start off. Passwords, keys and secrets is the one that starts on, since it hides no part of a person's life.

Amended 2026-12-09 (`2026-12-09_rules-are-topics-your-ai-applies.md`): a built-in topic is a topic rule the user's AI applies, never a hold. Switched on, it is kept from anyone the user writes to: their AI leaves it out of what it writes for someone. It never keeps anything from the user's own AI or from Uuli's search, so it has no Allow button. Its phrase is a plain label ("health").

- **Turn one on only if it matters to you.** Settings and the start screen say what a topic switched on does.
- **A switch the user saved wins.** Only a topic with no saved switch takes the default; a choice made before stays as it was.
- **Secrets stay protected whatever the switches say.** Passwords, keys and secrets is not a topic rule: it is still matched by its words. The door's secret and one-time code checks keep them out of memory from every source, and the writing corpus always drops credentials.
- Code: `BUILTIN_ON_BY_DEFAULT` in `packages/funnel/src/guard.ts`, read by `switchedOn` in `rules.ts`; `topicRules` in `apps/core/src/lib/server/gate/going-out.ts`.
