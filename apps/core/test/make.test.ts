import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { renderMarkdown as renderDraft } from '../src/lib/ui/markdown.ts';

test('a draft reads as formatted text, and its HTML never runs', () => {
  const html = renderDraft(
    '**Blocked.** I can’t open it.\n\n## To get the draft\n\n1. Open the doc\n2. Copy it\n\n- one\n- two\n\n<img src=x onerror=alert(1)>'
  );
  assert.match(html, /<p><strong>Blocked\.<\/strong> I can’t open it\.<\/p>/);
  assert.match(html, /<h3>To get the draft<\/h3>/);
  assert.match(html, /<ol><li>Open the doc<\/li><li>Copy it<\/li><\/ol>/);
  assert.match(html, /<ul><li>one<\/li><li>two<\/li><\/ul>/);
  assert.ok(!html.includes('<img'), 'HTML in a draft is shown as text');
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
});

test('the default Claude login keeps its tools in ~/.claude.json, others in their own folder', async () => {
  const home = mkdtempSync(join(tmpdir(), 'uuli-home-'));
  // Windows finds the home folder through USERPROFILE, macOS and Linux through HOME. A test is a
  // sandbox, which reads only the home UULI_SCAN_HOME names, so it names this one too.
  const keep = {
    HOME: process.env.HOME,
    USERPROFILE: process.env.USERPROFILE,
    UULI_SCAN_HOME: process.env.UULI_SCAN_HOME
  };
  try {
    process.env.HOME = home;
    process.env.USERPROFILE = home;
    process.env.UULI_SCAN_HOME = home;
    writeFileSync(
      join(home, '.claude.json'),
      JSON.stringify({ mcpServers: { gmail: {}, todoist: {} } })
    );
    mkdirSync(join(home, '.claude-work'));
    writeFileSync(
      join(home, '.claude-work', '.claude.json'),
      JSON.stringify({ mcpServers: { hubspot: {} } })
    );
    const { toolServers } = await import('../src/lib/server/agent-tools.ts');
    assert.deepEqual(toolServers({ cli: 'claude' }), ['gmail', 'todoist']);
    assert.deepEqual(toolServers({ cli: 'claude', profileDir: join(home, '.claude') }), [
      'gmail',
      'todoist'
    ]);
    assert.deepEqual(toolServers({ cli: 'claude', profileDir: join(home, '.claude-work') }), [
      'hubspot'
    ]);
  } finally {
    for (const [k, v] of Object.entries(keep))
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    rmSync(home, { recursive: true, force: true });
  }
});
