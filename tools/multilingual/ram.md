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

## Search and classification in one process (16 December 2026)

Compared with main at `64b1748`. Median physical footprint in MiB on one Apple Silicon Mac, summed over a fresh local Node process and its children. Each run used invented inputs, one query, classification of a moment and reaction, a mix of both, three batches of 15 inputs and four longer passages. Samples use macOS `proc_pid_rusage`. The pressure sample was taken after 500 ms at warning, before another request. This is an isolated workload. The rest of the app uses additional memory.

| Workload                                             | Main warm | Candidate warm | Main after warning | Candidate after warning |
| ---------------------------------------------------- | --------: | -------------: | -----------------: | ----------------------: |
| English, three runs each                             |       389 |            323 |                364 |                      50 |
| Multilingual small, three runs each                  |       870 |            699 |                392 |                      50 |
| Multilingual small, staged JavaScript, two runs each |       843 |            689 |                371 |                      21 |

All compared output hashes agreed before and after recovery. The staged check compiled the models package the same way as the desktop build. It did not run an installer.

A second test used two local Vite servers, each with a separate copy of the same fictional PGlite profile. We alternated the order for six cycles, each with a cold query, 15 more distinct queries, a warning and a return to normal. The median footprint of the server and children was 996 to 993 MiB warm and 969 to 604 MiB under pressure. The median first query took 231 to 265 ms. Warm queries took 5.0 to 5.1 ms. Measure these separately because the cost of restarting a model falls on the first request. Do not add the savings from the two tests.

In a Mac WebKit window on Home, type an unsent draft, search, minimize, simulate warning or critical pressure, return to normal and restore. Three cycles per build kept the same composer, draft and rendered content at the first snapshot. Check the animation by eye too. A snapshot cannot rule out a flash between frames.

### Follow-up checks

- Check first-query latency and indexing alongside interactive use on an 8 GB Mac. Watch for repeated starts and memory retained when cycling between indexing and search.
- Measure WebKit content and GPU processes separately on a full chat and a gallery. Check queued refreshes while hidden before considering any change to window lifetime. Preserve drafts, scroll, selection and running work.
- Keep a separate baseline for the signed app with native Postgres. A Dev server includes Vite, and the demo used PGlite.

Separate background processes for search and classification increased warm memory in the English test. Disabling ONNX weight prepacking for these text models changed outputs. Neither experiment is in the candidate.

### Smaller Macs and temporary buffers (16 December 2026)

Use the production Core build with the desktop Node binary on macOS, sandboxed with a fictional database and the AI CLI stubbed offline. Open Home, the pill and the drawing layer in hidden WebKit views. Search once, prepare the selected recognizer, then post the same five-second synthetic recording twice and the full 27-second recording through the dictation endpoint. Count the server and its children, the test host and its WebKit processes. Sample their physical footprint about every 20 ms from preparation through the final response. Check output hashes, first query, short repeat and longer recognition times.

The harness selected the 8 GiB policy on a larger Mac. PGlite ran instead of native Postgres. Hidden WebKit views cost less than visible windows, and the host omits the Tauri shell and live microphone. Compare builds within this test. Do not substitute these values for installed app measurements.

Medians of three runs per build against main at `62c774e`. All dictation response hashes matched.

| Measure                                  |  Main | Candidate |
| ---------------------------------------- | ----: | --------: |
| Before search, MiB                       | 1,086 |       406 |
| Just after search, MiB                   |   727 |       710 |
| Mean during speech requests, MiB         | 1,473 |     1,000 |
| Sampled peak during speech requests, MiB | 1,806 |     1,230 |
| First search, ms                         |   242 |       293 |
| Prepare speech, ms                       |   809 |       814 |
| Second five-second recording, ms         |   155 |       150 |
| Full recording, ms                       |   696 |       699 |

One additional idle check in the first candidate run found 367 MiB 63 seconds after recognition, before a pressure message. The first search costs about 51 ms more. Check this on a physical 8 GiB Mac. These are back-to-back audio submissions, with no wait for the duration of the recording.

A separate test of 20,000 cached vectors used 1,000-character excerpts. Keying by SHA-256 of the exact UTF-16 code units reduced retained JavaScript heap from 30 to 11 MiB for short sources and from 91 to 11 MiB for excerpts of longer sources. Both held the same count of Float32 vectors.

Compare the two Parakeet versions on three synthetic voices at different speeds and the joined recordings. Disabling the large allocation cache preserved all eight transcripts byte for byte. Shorter audio segments changed words, including one dropped syllable at higher speed. Keep the recognition windows unchanged.

Adding the hidden drawing view to a minimal WebKit host cost about 11 MiB and took 78 to 86 ms to become ready across three trials. Check the full shell before deferring that view, especially the first drag and first annotation.
