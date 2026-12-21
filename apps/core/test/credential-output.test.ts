import assert from 'node:assert/strict';
import { test } from 'node:test';
import { credentialOutput, captureSize } from '../src/lib/server/credential-output.ts';
test('only exact injected values of at least six characters are replaced, including overlaps', () => {
  const literals = ['short', 'x=abcdef', 'abcdefg', 'abcdef', 'private'];
  const { mask } = credentialOutput(literals);
  assert.equal(
    mask('short x=abcdefg abcdefabcdef private'),
    'short [private] [private][private] [private]'
  );
  assert.equal(mask('this is abcde'), 'this is abcde');
  assert.equal(mask('x=abcdefg ends here', 4), '[private] ends here');
  assert.equal(captureSize(12, literals), 20);
});
