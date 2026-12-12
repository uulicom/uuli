# The multilingual models' memory (2026-12-04)

Measured on an Apple silicon MacBook with `ram.mjs`: every model of a set loaded in one process, as Uuli loads them, then 2,000 passages embedded and 100 reads per heads model. "Footprint" is macOS's own measure, the Memory column in Activity Monitor. Speeds were taken while a training run shared the machine, so they compare with each other, not with earlier reports.

## Where the memory went

For path 1 (multilingual-e5-small, the distilled reaction model, the moments and questions model), before any change:

|                                                                                     | Footprint                          |
| ----------------------------------------------------------------------------------- | ---------------------------------- |
| Node and transformers.js                                                            | about 60 MB                        |
| Three tokenizers, each a letter-by-letter tree of 250,000 word pieces in JavaScript | about 500 MB of heap, more at load |
| Each model's weights copied into memory, the 96 MB word table among them            | about 250 MB per model             |
| Total, after the workload                                                           | **about 1,590 MB**                 |

## What changed, each with the same numbers out

| Step                                                                                    | Footprint after the workload | How it was checked                                                                                          |
| --------------------------------------------------------------------------------------- | ---------------------------- | ----------------------------------------------------------------------------------------------------------- |
| As it was                                                                               | 1,560 to 1,600 MB            |                                                                                                             |
| Weights in a file beside the graph, mapped from disk (`split-weights.mjs`, `export.py`) | about 1,215 MB               | Vectors bit-identical; English models, run 2 and both path 1 models give identical results in `evaluate.ts` |
| A set of word pieces instead of a tree, the raw word list let go (`light.ts`)           | 610 to 960 MB                | Tokens identical on 53,449 texts in eight languages                                                         |
| One tokenizer for both heads models (`tokenizerFor`)                                    | **880 to 895 MB**            | Same tokenizer.json, so the same tokens                                                                     |

JavaScript heap: 506 MB, then 87 MB, then 63 MB.

The rest is mostly memory the allocator keeps after loading and big batches and hands back when macOS asks for it. It moves between runs by up to 300 MB, which is why the middle row is a range.

Tried and dropped: turning off ONNX Runtime's memory pool (`enableCpuMemArena: false`). It was about 70 MB worse and slower.

## The export fix

`export.py` matched the heads by parts of names. "act" also matched each layer's `intermediate_act_fn` and "shape" each `Reshape`, so 24 of the encoder's 72 weight tables stayed full size. With exact names, a heads model is 118 MB instead of 145 MB. Path 1's results moved by at most a point either way in each language (`evaluate.ts`), and its reactions stayed at zero harmful outside English.

## Other sets, with every saving

| Set                                                                      | Footprint after the workload |
| ------------------------------------------------------------------------ | ---------------------------- |
| Today's English: bge-small-en, reactions, moments                        | 320 to 370 MB                |
| Live now: multilingual-e5-small, run 2 heads, the English reaction model | about 625 MB                 |
| Path 1                                                                   | about 890 MB                 |
