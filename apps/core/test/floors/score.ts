// Scores pairs with the bundled English model, in a process of its own: `embed` refuses the real
// model under the test runner, so `floors.calibration.test.ts` runs this without the runner's mark,
// as `packages/models/test/same-vector.test.ts` does. Reads `[a, b, aIsQuery][]` as JSON on stdin
// and writes one similarity per pair, on the English scale, as JSON on stdout. Exits 2 when the
// weights are missing.
import { embed, modelsPresent, similarity } from '@uuli/models';

if (!modelsPresent().embeddings) {
  console.error(
    'The embedding weights are missing. Fetch them once: npm run fetch -w @uuli/models'
  );
  process.exit(2);
}

const chunks: Buffer[] = [];
for await (const c of process.stdin) chunks.push(c as Buffer);
const pairs = JSON.parse(Buffer.concat(chunks).toString('utf8')) as [string, string, boolean][];

const passages = [...new Set(pairs.flatMap(([a, b, q]) => (q ? [b] : [a, b])))];
const queries = [...new Set(pairs.filter(([, , q]) => q).map(([a]) => a))];
const [pv, qv] = await Promise.all([
  embed(passages),
  queries.length ? embed(queries, { query: true }) : Promise.resolve([])
]);
const passage = new Map(passages.map((t, i) => [t, pv[i]]));
const query = new Map(queries.map((t, i) => [t, qv[i]]));

const scores = pairs.map(([a, b, q]) => similarity((q ? query : passage).get(a)!, passage.get(b)!));
// The model's thread would keep the process open: leave once the scores are written.
process.stdout.write(JSON.stringify(scores), () => process.exit(0));
