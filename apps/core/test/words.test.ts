import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sourcesRule } from '../src/lib/server/answer-rules.ts';
import { askSystem } from '../src/lib/server/ask.ts';
import { draftSystem } from '../src/lib/server/drafts.ts';
import { mcpInstructions } from '../src/lib/server/mcp.ts';
import { mirrorSystem } from '../src/lib/server/mirror.ts';
import { overlaySystem } from '../src/lib/server/overlay.ts';
import { revealSystem } from '../src/lib/server/think.ts';
import { sortSystem } from '../src/lib/server/watch/sort.ts';
import { guideSystem } from '../src/lib/server/writing/guide.ts';
import { wordsFor, type Words } from '../src/lib/platform.ts';
import { appHelp, fileWritePrerequisite } from '../src/lib/capabilities.ts';
import { cannotSee } from '../src/lib/cannot-see.ts';

// Every prompt that names the computer. Steps that rewrite a prompt change its words, never how
// it names the computer, so the rows below read each prompt from its export.
const PROMPTS: ((w: Words) => string)[] = [
  askSystem,
  draftSystem,
  mcpInstructions,
  mirrorSystem,
  overlaySystem,
  revealSystem,
  sortSystem,
  guideSystem
];

test('Windows help names the panel shortcut and the limits of alerts', () => {
  const help = appHelp(wordsFor('PC'));
  assert.match(help, /Ctrl\+Alt\+U/);
  assert.match(help, /Ctrl\+K/);
  assert.match(help, /chat alert previews/);
  assert.doesNotMatch(help, /Mac|Command K|People \(review/);
});

test('file settings only offer commands where the sandbox runs', () => {
  for (const inline of [true, false]) {
    assert.doesNotMatch(fileWritePrerequisite(false, false, inline, false), /command|repo|tests/i);
    assert.match(fileWritePrerequisite(false, false, inline, true), /command/i);
  }
});

test('connecting before a first scan never assumes Windows app history', () => {
  const w = wordsFor('PC');
  assert.doesNotMatch(sourcesRule({ liveReads: true }, w), /their apps and time/);
  assert.doesNotMatch(sourcesRule({ sources: { apps: false } }, w), /their apps and time/);
  assert.match(sourcesRule({ sources: { apps: true } }, w), /their apps and time/);
});

const escape = (s: string) => s.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');

test("each prompt's Mac and PC text differ only in platform words and available sources", () => {
  const mac = wordsFor('Mac');
  const pc = wordsFor('PC');
  // Each Mac word and the PC word in its place, the longest first so "macOS" is not read as "Mac".
  const swap = new Map<string, string>();
  for (const key of Object.keys(mac) as (keyof Words)[]) {
    const [m, p] = [mac[key], pc[key]];
    if (typeof m === 'string' && typeof p === 'string' && m !== p) swap.set(m, p);
  }
  const words = new RegExp(
    [...swap.keys()]
      .sort((a, b) => b.length - a.length)
      .map(escape)
      .join('|'),
    'g'
  );
  for (const prompt of PROMPTS) {
    // Windows has notification previews and foreground samples. Swap that whole description
    // before checking the rest of each prompt, including the Apple Mail exception.
    const onMac = prompt(mac)
      .replace(sourcesRule(null, mac), sourcesRule(null, pc))
      .replace(cannotSee(mac), cannotSee(pc))
      .replace(words, (w) => swap.get(w)!);
    assert.equal(onMac, prompt(pc), prompt.name);
  }
});

test('on a PC every prompt names the computer and never the Mac', () => {
  for (const prompt of PROMPTS) {
    const text = prompt(wordsFor('PC'));
    assert.match(text, /\bcomputer\b/, prompt.name);
    assert.doesNotMatch(text, /\bMac\b/, prompt.name);
  }
});
