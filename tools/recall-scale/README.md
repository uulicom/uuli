# Passage recall at scale

Run from the checkout root on a development Mac with Node 24, bundled models and native PostgreSQL assets. Use fresh scratch directories. Five million passages need about 45 GB free and memory for a 20 GB index build plus workers. Only generated text is used. The loader replaces indexes in its disposable database.

For a quick test omit the encoding loop and set n=315. For a smaller scale use one shard per 10,000 rows. Reuse the same database across revisions with a fresh label for each measurement. Never run two database commands on it at once.

```sh
set -e
T=tools/recall-scale
D=$(mktemp -d /private/tmp/recall.XXXXXX)
echo "$D"
touch "$D/encode.log"
n=5000000
for i in {0..9}; do
  UULI_EMBEDDER=multilingual-e5-small node "$T/encode.mjs" "$D" "$i" 10 500 >>"$D/encode.log" 2>&1 &
done
wait
node "$T/load.mjs" "$D" "$n"
node "$T/measure.mjs" "$D" "$n" trial
```

For incremental controls use a separate fresh 100,000-row database. Run control.mjs with the scratch path and mixed, late or early as the next argument before measuring. Each control truncates and reinserts the synthetic rows against the live index. Record the order of controls since physical order can carry over.

The first 84 queries cover 36 designated passages, including four variants of each of 16 questions and 20 persona probes. Check first place and presence in the first ten. The 315 fixed records are followed by short English notes from eight templates. Sixteen common-topic controls run when the background is large enough. The final 16 questions have no answer. Count returned evidence separately from correctness. A match can still be irrelevant or out of date. No generated answers are scored.

The runner calls explicit chat search with the local model and fixed time, one untitled file per passage. Timings exclude query embedding. This stress test probes rare topics surrounded by repeated patterns. It cannot estimate typical customer accuracy. Keep generated files in scratch.

To compare encoders independently of the app and its gates on 315 fixed and 2,000 background notes, run the following with locally provisioned weights. This diagnostic compares cosine ranks before and after subtracting the mean passage vector. It never reads a profile. The base model has wider vectors and needs its own assets.

```sh
UULI_EMBEDDER=multilingual-e5-small node tools/recall-scale/encoders.mjs
UULI_EMBEDDER=multilingual-e5-base node tools/recall-scale/encoders.mjs
```

Set VALIDATE=1 for 16 additional paraphrases about different persona records. Keep them separate from the 84-question development suite. The extra probes were written after the ranking changes. To compare revisions, use this same measure.mjs for every revision and point it at the same synthetic database. Roll up the first 84 lines only for the original metric.

## Five million passage run

Each stage used the same database. The baseline includes the runner only. Stage one shares one exact search. Stage two adds centered candidates. Stage three reorders competing evidence. Times include term expansion and exclude the initial query embedding. Use the midpoint of both middle times for the median below. The runner prints the upper middle observation.

| Measure                       | Baseline | Exact | Wording | Corrections |
| ----------------------------- | -------: | ----: | ------: | ----------: |
| Top ten of 84                 |       46 |    52 |      64 |          64 |
| First of 84                   |       35 |    39 |      45 |          52 |
| Direct top ten of 16          |       15 |    16 |      16 |          16 |
| Paraphrase top ten of 16      |        1 |     2 |       7 |           7 |
| Competing facts first of 16   |        3 |     3 |       4 |           9 |
| Translated top ten of 16      |        4 |     7 |      10 |          10 |
| Persona top ten of 20         |       16 |    16 |      17 |          17 |
| New validation top ten of 16  |        3 |     4 |       7 |           7 |
| Common top ten of 16          |       16 |    16 |      16 |          16 |
| Unanswered with results of 16 |       12 |    12 |      13 |          13 |
| Median ms on original 84      |      706 |  1199 |    2114 |        2077 |

An exploratory offline replay gave GPT-OSS 20B up to ten synthetic notes in rank order and each version's guidance about factual answers. On 16 paraphrases and 16 competing-fact questions the model cited the designated note 11 times at baseline and 21 times after the changes. Across 16 unanswered probes it declined all 16 at baseline and 15 in the final replay. It still guessed the wrong dish for a dietary question and attributed approval to an unrelated person. The answer guidance was tuned on this replay. Treat it as a diagnostic, not an independent evaluation of production chat. The runner itself calls no answering model.

## Optional local cross-encoder

Use an Apple silicon development Mac. The app never provisions this model automatically. This experiment has no release manifest or production download. The [multilingual MiniLM cross-encoder](https://huggingface.co/cross-encoder/mmarco-mMiniLMv2-L12-H384-v1/tree/1427fd652930e4ba29e8149678df786c240d8825) runs the ARM64 quantized ONNX export with a 384-token pair limit. The provisioning script downloads only pinned public model files, verifies their SHA-256 hashes, and installs in a developer-supplied assets root. Inference uses Uuli's existing local model process. No questions or passages are included in a download.

For a disposable overlay separate from the running app, run the following in the checkout root after loading the synthetic database. Use an ordinary checkout with local model assets and no pack overrides. Keep the overlay for all commands below.

```sh
overlay=$(mktemp -d /private/tmp/recall.XXXXXX)
assets="$overlay/server/packages/models/assets"
mkdir -p "$assets"
for part in Xenova uuli; do ln -s "$PWD/packages/models/assets/$part" "$assets/$part"; done
node tools/recall-scale/provision.mjs "$assets"
export UULI_RESOURCES="$overlay"
for mode in original fast deep adaptive; do
  VALIDATE=1 ROUTE="$mode" node tools/recall-scale/measure.mjs "$D" "$n" "$mode"
done
for index in {0..5}; do
  person=$(mktemp -d /private/tmp/recall.XXXXXX)
  touch "$person/encode.log"
  node tools/recall-scale/history-run.mjs "$person" "$index"
  echo "$person/history.ndjson"
done
```

Original uses the preceding exact and centered search. Fast uses indexed and word results. Deep scores the expanded candidates on every vector lookup. Adaptive can finish on fast results or continue to deep scoring. The route field records what ran, including unavailable if scoring failed. These explicit overrides are for evaluation only. Ordinary chat setup and quick find do not run the new scorer.

Each history has six designated facts with competing versions, twelve records in all, plus a separate slice of fictional background correspondence. The first four questions per person use different wording, the last two target specific details and two further probes are unanswerable. These small isolated archives complement the highly repetitive large corpus. Keep both evaluations separate. Count source retrieval, rank and any returned material on negatives separately from actual generated answers.

Compare the four files in mode order with `node tools/recall-scale/compare.mjs "$D"/{original,fast,deep,adaptive}.ndjson`. For the small histories pass their six history.ndjson paths instead. The comparison checks the same ordered labels, counts early exits, and flags hits lost relative to deep search. Fast means the leading candidate uniquely covered every key term. Verified means the three leading candidates were checked locally and the first scored high with a clear lead. Both avoid the full scans in adaptive mode. Forced fast mode always stops after the index.

These histories are development cases. We used them to fix the missing center estimate on small archives and to exclude weak unrelated semantic hits when two lexical results agree on at least two terms. With fewer than 128 sampled embeddings the deep route estimates the center from the whole history only if there are at most 6,400 embeddings. The ranker combines the local model score with reciprocal rank from centered search. A high score is a relevance signal only. Check generated answers separately, especially when a plausible source mentions the subject but omits the requested detail.

Search timings include retrieval and pair scoring. They exclude query embedding and answer generation. Use the same database for all modes, record which ran first, and compare early exits against the same questions in deep mode. Approximate index rebuilds and cache warming can change results.

The repeated-vocabulary controls exposed a regression when the model preferred a similarly named place. They informed the final ranking rule. For queries with at least five key terms, deep search protects a unique lexical candidate covering all but at most one term with a contiguous sequence of three key terms. It applies the same number and version checks as early stopping. This changes ordering only. Treat the controls as development cases too.
