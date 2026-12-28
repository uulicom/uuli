Decision (2026-12-28, Uuli): In a development build with the verified optional multilingual cross-encoder, explicit memory search tries the index first. A unique full term match can finish there. A small local check can also accept a strong leading result over its competitors. Ambiguous matches and recognized version questions get exact retrieval and local pair scoring. The scorer sees only local candidates allowed by the passage switch. The gate, revision checks, per-item caps and response budget still apply.

Matching a question and a passage together can distinguish a related note from the requested fact. Loose paraphrases also need the independent embedding order when the pair model has little evidence. Preserve that signal in the final ordering. A missing model keeps the existing search. A failed score falls back to the prior exact results. Cancellation still stops the lookup.

See apps/core/src/lib/server/recall/rerank.ts and tools/recall-scale/README.md.
