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
