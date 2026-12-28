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
