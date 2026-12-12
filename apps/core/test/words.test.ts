import assert from 'node:assert/strict';
import { test } from 'node:test';
import { askSystem } from '../src/lib/server/ask.ts';
import { draftSystem } from '../src/lib/server/drafts.ts';
import { mcpInstructions } from '../src/lib/server/mcp.ts';
import { mirrorSystem } from '../src/lib/server/mirror.ts';
import { overlaySystem } from '../src/lib/server/overlay.ts';
import { revealSystem } from '../src/lib/server/think.ts';
import { sortSystem } from '../src/lib/server/watch/sort.ts';
import { guideSystem } from '../src/lib/server/writing/guide.ts';
import { wordsFor, type Words } from '../src/lib/platform.ts';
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

const escape = (s: string) => s.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');

test("each prompt's Mac and PC text differ only in the words wordsFor gives", () => {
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
    // The cannot-see sentence names the Mac's own Mail app, which a PC has no word for, so it is
    // swapped whole first. `words` matches only the keys of `swap`, so each match has its PC word.
    const onMac = prompt(mac)
      .replace(cannotSee(mac), cannotSee(pc))
      .replace(words, (w) => swap.get(w)!);
    assert.equal(onMac, prompt(pc), prompt.name);
  }
});

test('on a PC every prompt names the PC and never the Mac', () => {
  for (const prompt of PROMPTS) {
    const text = prompt(wordsFor('PC'));
    assert.match(text, /\bPC\b/, prompt.name);
    assert.doesNotMatch(text, /\bMac\b/, prompt.name);
  }
});
