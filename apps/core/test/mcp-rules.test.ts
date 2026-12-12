// my_rules over MCP: the connected AI reads the user's privacy rules, each a topic with who it is
// kept from, so it can leave the topic out of what it writes for those people
// (docs/decisions/2026-12-09_rules-are-topics-your-ai-applies.md). Invented rules only.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { useEmbedder } from '@uuli/models';

const dir = mkdtempSync(join(tmpdir(), 'uuli-mcp-rules-'));
process.env.UULI_HOME = join(dir, 'uuli');
process.env.UULI_NO_WATCH = '1';
mkdirSync(process.env.UULI_HOME, { recursive: true });
after(() => rmSync(dir, { recursive: true, force: true }));
before(() => useEmbedder(async (texts) => texts.map(() => new Array<number>(384).fill(0.05))));
after(() => useEmbedder(null));

const { call } = await import('./mcp-call.ts');
const { memory } = await import('@uuli/memory');
const { addNeverSay } = await import('../src/lib/server/gate/rules.ts');

test('my_rules gives each topic with who it is kept from, and a built-in topic the user turned on', async () => {
  await addNeverSay('the boat loan', { people: ['Ivo Brandt'], except: ['Odile Vane'] });
  await addNeverSay('the kiln repair', { groups: ['work'], standIn: 'a workshop job' });
  const mem = await memory();
  await mem.saveGuardrail({
    id: 'builtin:health',
    kind: 'never_say',
    phrase: 'health',
    category: 'health',
    builtin: true,
    enabled: true
  });
  const text = await call('my_rules');
  assert.match(text, /the boat loan/);
  assert.match(text, /Kept from: Ivo Brandt, but Odile Vane may know/);
  assert.match(text, /the kiln repair/);
  assert.match(text, /Kept from: work people/);
  assert.match(text, /In its place: \\?"a workshop job\\?"/);
  assert.match(text, /health/);
  assert.match(text, /Kept from: anything written for someone else/);
  assert.doesNotMatch(text, /passwords, keys and secrets/, 'the secrets check is not a topic');
  const rows = (await mem.egress({ limit: 10 })).filter((r) => r.purpose === 'mcp:my_rules');
  assert.equal(rows.length, 1, 'the answer is on the ledger');
});

test('my_rules with no rules says there are none to apply', async () => {
  const mem = await memory();
  for (const g of (await mem.guardrails()).filter((x) => !x.builtin))
    await mem.deleteGuardrail(g.id);
  await mem.saveGuardrail({
    id: 'builtin:health',
    kind: 'never_say',
    phrase: 'health',
    category: 'health',
    builtin: true,
    enabled: false
  });
  const text = await call('my_rules');
  assert.doesNotMatch(text, /Kept from/);
});
