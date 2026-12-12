// What a typed turn may carry out of the session file: no address, number or link, and no turn at
// all unless the AI prompts switch is on, whatever the every-turn switch says. Each test writes
// its own made-up home in a temp folder; the real home is never read.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readTurns } from '../src/scanners/prompts.ts';
import { agentsScanner } from '../src/scanners/agents.ts';
import { ctxFor, tempHome } from './helpers.ts';

const NOW = new Date('2026-11-18T12:00:00Z');
const YESTERDAY = new Date(NOW.getTime() - 86_400_000);

/** A made-up home with one Claude session of the tidewick project holding `turns`. */
function homeWith(turns: string[]) {
  const t = tempHome();
  const project = join(
    t.home,
    '.claude',
    'projects',
    `${t.home.replace(/[/.]/g, '-')}-code-tidewick`
  );
  mkdirSync(project, { recursive: true });
  const path = join(project, 's1.jsonl');
  const lines = turns.map((content) =>
    JSON.stringify({ type: 'user', entrypoint: 'cli', message: { role: 'user', content } })
  );
  writeFileSync(path, lines.join('\n') + '\n');
  utimesSync(path, YESTERDAY, YESTERDAY);
  return t;
}

test('a typed turn keeps its words but not an address, a phone number or a link', async () => {
  const h = homeWith([
    'Send the glaze order to bea@example.com or call +1 503 555 0199, see https://example.com/kiln'
  ]);
  try {
    const { items } = await readTurns(ctxFor(h.home, [], NOW, { aiPrompts: true, aiTurns: true }));
    const body = String(items[0]?.body);
    assert.match(body, /Send the glaze order to \[email\] or call \[number\], see \[link\]/);
    assert.doesNotMatch(body, /bea@example\.com|555|example\.com\/kiln/);
  } finally {
    h.cleanup();
  }
});

test('with AI prompts off, the every-turn switch alone reads nothing the user typed', async () => {
  const h = homeWith(['Plan the kiln firing schedule for Friday']);
  try {
    const items = await agentsScanner.run(
      ctxFor(h.home, [], NOW, { aiPrompts: false, aiTurns: true })
    );
    assert.ok(
      items.some((i) => i.kind === 'agent-project'),
      'the session is still counted'
    );
    assert.deepEqual(
      items.filter((i) => i.kind === 'prompt'),
      []
    );
  } finally {
    h.cleanup();
  }
});
