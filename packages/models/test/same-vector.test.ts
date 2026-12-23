// A text must get the same vector whatever it is embedded with, or topics and search move when
// unrelated texts change. That is a property of the model's batching, so this test runs the real
// model: a stand-in set with useEmbedder replaces the model, and its batching with it, and would
// pass on the old code too. embed refuses the model under the test runner, so no other test loads
// it by accident; this one asks for it on purpose, in a child process without the runner's mark.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

const MODELS = new URL('../src/index.ts', import.meta.url).href;

const TEXTS = [
  'Sourdough hydration calculator',
  'Harbour Lane pottery studio: wheel throwing for beginners, Thursday evenings',
  'futsal',
  'Notes from the lighthouse keepers book club, chapter four, and who brings the cake next week',
  'Invoice 2041 for the Tidewick letterpress posters'
];

const CHILD = `
import { embed, modelsPresent } from ${JSON.stringify(MODELS)};
if (!modelsPresent().embeddings) {
  console.error('The embedding weights are missing. Fetch them once: npm run fetch -w @uuli/models');
  process.exit(2);
}
const texts = ${JSON.stringify(TEXTS)};
const differ = [];
for (const query of [false, true]) {
  const together = await embed(texts, { query });
  for (let i = 0; i < texts.length; i++) {
    const [alone] = await embed([texts[i]], { query });
    if (alone.some((x, j) => x !== together[i][j])) differ.push((query ? 'query: ' : '') + texts[i]);
  }
}
console.log(JSON.stringify(differ));
`;

test('a text gets a bit-identical vector alone and inside a batch, as a document and as a query', () => {
  // Without the test runner's variable, which is what refuses the real model here; still sandboxed,
  // and the sandbox never refuses the bundled models.
  const env: NodeJS.ProcessEnv = { ...process.env, UULI_SANDBOX: '1' };
  delete env.NODE_TEST_CONTEXT;
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', CHILD], {
    env,
    encoding: 'utf8'
  });
  assert.deepEqual(JSON.parse(out), [], 'these texts got a different vector inside the batch');
});

test('a failed extractor load can recover in the same model process when weights arrive', () => {
  const inference = new URL('../src/inference.ts', import.meta.url).href;
  const env: NodeJS.ProcessEnv = { ...process.env, UULI_SANDBOX: '1' };
  delete env.NODE_TEST_CONTEXT;
  const retry = `
    import assert from 'node:assert/strict';
    import { mkdtempSync, rmSync } from 'node:fs';
    import { join } from 'node:path';
    import { tmpdir } from 'node:os';
    import { infer } from ${JSON.stringify(inference)};
    import { assetsDir, embedderSpec } from ${JSON.stringify(MODELS)};
    const { model, pooling, dims } = embedderSpec();
    const request = { kind: 'embed', model, pooling, texts: ['Sample for retry'] };
    const empty = mkdtempSync(join(tmpdir(), 'uuli-no-weights-'));
    try {
      const failed = infer({...request, assets: empty});
      await assert.rejects(failed);
      const result = await infer({...request, assets: assetsDir()});
      assert.equal(result.data.length,dims);
      assert.ok(result.data.every(Number.isFinite));
    } finally {
      rmSync(empty, {recursive:true,force:true});
    }
  `;
  execFileSync(process.execPath, ['--input-type=module', '-e', retry], { env, timeout: 30000 });
});
