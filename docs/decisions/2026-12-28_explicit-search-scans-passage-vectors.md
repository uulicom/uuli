Decision (2026-12-28, Uuli): When a chat or connected client explicitly searches memory, use exact passage distances and share the nearest rows between both retrieval steps.

Rare topics can disappear from an approximate index as other subjects grow. A deliberate lookup can take longer to find them. Quick find and ordinary context keep their existing cost. The same gates, scores and budgets apply.

See apps/core/src/lib/server/kept-search.ts and tools/recall-scale/README.md.
