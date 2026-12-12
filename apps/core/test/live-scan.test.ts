// Reading scans on the Mac (2026-12-08): a chat's read_file reads the words in a photo of paper
// and says they came from a scan, a scanned document's passages say so in their title, and the
// answer rules tell the AI to say so too. A stand-in helper answers for macOS's text recognition.
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

const root = mkdtempSync(join(tmpdir(), 'uuli-live-scan-'));
const home = join(root, 'home');
const saved = { ...process.env };
process.env.UULI_HOME = join(root, 'uuli');
process.env.UULI_SCAN_HOME = home;
process.env.UULI_NO_WATCH = '1';
mkdirSync(join(home, 'Desktop'), { recursive: true });
mkdirSync(process.env.UULI_HOME, { recursive: true });
after(() => {
  process.env = saved;
  rmSync(root, { recursive: true, force: true });
});

const helper = join(root, 'read-scan.sh');
writeFileSync(
  helper,
  // printf, not echo: sh's echo would turn the answer's \n into a real line break.
  `#!/bin/sh\ncat > /dev/null\nprintf '%s\\n' '${JSON.stringify({
    ok: true,
    kind: 'image',
    pageCount: 1,
    pages: [{ page: 1, text: 'Wren Court residents\nBins go out on Tuesday night from next week.' }]
  })}'\n`
);
chmodSync(helper, 0o755);
process.env.UULI_SCAN_HELPER = helper;

const { readFile } = await import('../src/lib/server/live/files.ts');
const { passagesOf } = await import('../src/lib/server/passages/keep.ts');
const { SCAN_RULE, sourcesRule } = await import('../src/lib/server/answer-rules.ts');
const { wordsFor } = await import('../src/lib/platform.ts');

const mac = process.platform === 'darwin';

test(
  'read_file reads the words in a photo of paper and says they came from a scan',
  { skip: !mac && 'macOS text recognition is on the Mac only' },
  async () => {
    writeFileSync(join(home, 'Desktop', 'notice.jpg'), 'a photo of a notice');
    const r = await readFile('~/Desktop/notice.jpg', 1, 50, null);
    assert.equal(r.lines.length, 1);
    assert.match(
      r.lines[0].passage?.head ?? '',
      /^File · ~\/Desktop\/notice\.jpg · read from a scan · lines 1 to 1 of 1$/
    );
    assert.match(r.lines[0].passage?.passage ?? '', /Bins go out on Tuesday night/);
    assert.ok(r.notes.some((n) => /read from a scan/.test(n)));
  }
);

test('an image that is not a kind Uuli reads words in is still refused', async () => {
  writeFileSync(join(home, 'Desktop', 'logo.gif'), Buffer.from([0x47, 0x49, 0x46, 0, 0, 0]));
  const r = await readFile('~/Desktop/logo.gif', 1, 50, null);
  assert.equal(r.lines.length, 0);
});

test('a scanned document keeps its passages with "read from a scan" in their title', () => {
  const item = {
    source: 'files' as const,
    kind: 'doc',
    key: '~/Downloads/Results.pdf',
    label: 'Results.pdf',
    text: 'A pdf document in Downloads, about 40 words read from a scan.',
    weight: 1,
    facts: { scanned: 2 },
    body: 'Peg 14 Dennis Hartley 11 lb 6 oz.'
  };
  assert.equal(passagesOf(item)[0].title, 'Results.pdf (read from a scan)');
  assert.equal(passagesOf({ ...item, facts: {} })[0].title, 'Results.pdf');
});

test('with documents read, the answer rules ask the AI to say an answer came from a scan', () => {
  const w = wordsFor('Mac');
  const on = { sources: { files: true }, deep: { documents: true } } as never;
  const off = { sources: { files: true }, deep: { documents: false } } as never;
  assert.ok(sourcesRule(on, w).includes(SCAN_RULE));
  assert.ok(!sourcesRule(off, w).includes(SCAN_RULE));
});
