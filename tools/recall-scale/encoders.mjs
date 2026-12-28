// Compare retrieval models on identical, small, invented data without changing memory.
import { fixtures } from './fixtures.mjs';
import { questions, personaQuestions } from './questions.mjs';
import { embed, embedderName } from '@uuli/models';
import { record } from './corpus.mjs';
for (const [needle, text] of personaQuestions)
  questions.push({ text, id: fixtures.find((r) => r.text.includes(needle)).id, group: 'persona' });
const notes = fixtures.concat(
  Array.from({ length: 2000 }, (_, i) => ({ id: 'b' + i, text: record(i) }))
);
const passages = await embed(notes.map((x) => x.text));
const query = await embed(
  questions.map((x) => x.text),
  { query: true }
);
function cosine(a, b) {
  let dot = 0,
    aa = 0,
    bb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    aa += a[i] ** 2;
    bb += b[i] ** 2;
  }
  return dot / Math.sqrt(aa * bb);
}
const mean = passages[0].map((_, i) => passages.reduce((sum, v) => sum + v[i], 0) / notes.length);
const center = (v) => v.map((x, i) => x - mean[i]);
for (const centered of [false, true]) {
  const vectors = centered ? passages.map(center) : passages;
  const result = questions.map(({ id, group }, j) => {
    const q = centered ? center(query[j]) : query[j];
    const rank =
      vectors
        .map((v, i) => ({ id: notes[i].id, score: cosine(q, v) }))
        .sort((a, b) => b.score - a.score)
        .findIndex((r) => r.id === id) + 1;
    return { group, rank };
  });
  for (const group of ['all', 'paraphrase', 'translated']) {
    const rows = result.filter((r) => group === 'all' || r.group === group);
    console.log(
      embedderName(),
      centered ? 'centered' : 'raw',
      group,
      rows.length,
      'first',
      rows.filter((r) => r.rank === 1).length,
      'top10',
      rows.filter((r) => r.rank <= 10).length
    );
  }
}
