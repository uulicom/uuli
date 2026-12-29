// The server's own sentences that name the computer, beyond the prompts words.test.ts renders:
// the pipeline's stage messages, the summary headings, the reveal and mirror requests, the day
// line, the voice guide's measured line, Organize's labels and reasons, and the app a noted file
// change is filed under. Each sits inside code that needs the AI, the database or a whole scan,
// so this test reads every `here.<word>` in lib/server from the syntax tree and fills in the
// words, rather than running that code. The rest of a sentence shows as `${expression}`.
//
// On the Mac each must read byte for byte as its literal below. A new `here.<word>` in lib/server
// fails here until it is listed.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { test } from 'node:test';
import ts from 'typescript';
import { wordsFor, type Words } from '../src/lib/platform.ts';

const SERVER = join(import.meta.dirname, '..', 'src', 'lib', 'server');

/** Each file's sentences in source order: on the Mac, and on a PC. */
const SITES: Record<string, { mac: string; pc: string }[]> = {
  'ideas.ts': [{ mac: 'What Uuli found on this Mac:', pc: 'What Uuli found on this computer:' }],
  'mirror.ts': [{ mac: 'What Uuli found on this Mac:', pc: 'What Uuli found on this computer:' }],
  'organize/apply.ts': [{ mac: 'Trash', pc: 'Recycle Bin' }],
  'organize/plan.ts': [
    { mac: 'Move to Trash', pc: 'Move to Recycle Bin' },
    {
      mac: 'Each one has a second copy or a low-res version. Uuli keeps the full copy and suggests the Trash for the extra one.',
      pc: 'Each one has a second copy or a low-res version. Uuli keeps the full copy and suggests the Recycle Bin for the extra one.'
    },
    {
      mac: 'A newer version of each one sits beside it. Uuli keeps the newest and suggests the Trash for the rest.',
      pc: 'A newer version of each one sits beside it. Uuli keeps the newest and suggests the Recycle Bin for the rest.'
    },
    {
      mac: 'Nobody has opened or changed these since. Archive them out of the way, or move them to the Trash.',
      pc: 'Nobody has opened or changed these since. Archive them out of the way, or move them to the Recycle Bin.'
    }
  ],
  'processors/moments.ts': [{ mac: 'Finder', pc: 'File Explorer' }],
  'pipeline.ts': [
    { mac: 'Looking around your Mac', pc: 'Looking around your computer' },
    { mac: 'Understanding it, on this Mac', pc: 'Understanding it, on this computer' },
    // The full text (2026-12-01): a new stage line, not in cb81353.
    { mac: 'Keeping the full text, on this Mac', pc: 'Keeping the full text, on this computer' }
  ],
  'think.ts': [
    { mac: '## This Mac', pc: '## This computer' },
    {
      mac: '## Messages and chats (last 90 days; read on the Mac, never quoted)',
      pc: '## Messages and chats (last 90 days; read on the computer, never quoted)'
    },
    { mac: '## Devices they use with this Mac', pc: '## Devices they use with this computer' },
    {
      // The sealed request: the summary and the told section are parts of their own after it.
      mac: '${todayLine(now)}\nHere is what Uuli found on this Mac.',
      pc: '${todayLine(now)}\nHere is what Uuli found on this computer.'
    }
  ],
  'topics-stage.ts': [
    {
      mac: '## Topics found on this Mac (clusters of pages, documents, commits and prompts, by share)',
      pc: '## Topics found on this computer (clusters of pages, documents, commits and prompts, by share)'
    }
  ],
  // The heading alone: `dayText` and recall add the hour lines under it, so the day reads as it did.
  'watch/context.ts': [
    {
      mac: 'Their day, ${label} (as Uuli noted it on their Mac):',
      pc: 'Their day, ${label} (as Uuli noted it on their computer):'
    }
  ],
  'writing/guide.ts': [
    { mac: 'Measured on their Mac:\n${style}', pc: 'Measured on their computer:\n${style}' }
  ]
};

// New tool descriptions can span several paragraphs. Check each location
// in source order, and compare the entire prompt across systems below.
const PROMPTS: Record<string, string[]> = {
  'ask.ts': ['Never search the Mac, memory', 'Recall on this Mac (the embedding model, no AI)'],
  'mcp-reads.ts': ['Uuli kept it on the Mac'],
  'mcp.ts': ["One day on the user's Mac", 'measured on their Mac'],
  'quick-find.ts': ['A test copy does not open Finder.', 'Finder did not open.'],
  'their-words.ts': ['kept on this Mac'],
  'today.ts': ["from their Mac's clock"],
  'ai/call.ts': ['may not read this Mac'],
  'ai/ollama.ts': ['Start Ollama on this Mac', 'Start Ollama on this Mac'],
  'ai/page.ts': ['That address is on this Mac', 'resolves to this Mac'],
  'ai/purposes.ts': ['Your chat read this Mac'],
  'cares/infer.ts': ['weekend days you used the Mac'],
  'gate/index.ts': ['omitted context stayed on their Mac'],
  'life/suggest.ts': ["On the user's Mac", 'facts the Mac records'],
  'live/files.ts': ['Read just now, on this Mac', 'Read just now, on this Mac'],
  'live/history.ts': ['No browser on this Mac'],
  'live/map.ts': ['What Uuli keeps on this Mac'],
  'live/pages.ts': ['kept on this Mac'],
  'live/read-day-tool.ts': ['as Uuli noted it on their Mac', "in front on the user's Mac"],
  'live/repo.ts': Array(4).fill('Read just now, on this Mac'),
  'live/search.ts': ['Read just now, on this Mac'],
  'live/server.ts': [
    "Uuli's own tools, on the user's Mac",
    "Uuli keeps from the user's Mac",
    "one folder on the user's Mac",
    "one file's text on the user's Mac",
    "Files on the user's Mac",
    'comes from the Mac',
    "history on the user's Mac",
    "one text file on the user's Mac",
    "web page (.html) on the user's Mac"
  ],
  'live/writes.ts': [
    'Changed just now, on this Mac',
    'Approved on this Mac',
    'Proposal sent to the file card on this Mac',
    'Changed just now, on this Mac',
    'Proposal sent to the file card on this Mac',
    'Offered just now, on this Mac',
    'Committed just now, on this Mac'
  ],
  'recall/past.ts': ["from the Mac's own history"],
  'recall/prompt.ts': ['Read just now, on this Mac'],
  'reveal/write.ts': [
    'The Mac restores a contact number',
    'Never infer what this Mac is mainly used for'
  ]
};

const isHere = (n: ts.Node): n is ts.PropertyAccessExpression =>
  ts.isPropertyAccessExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'here';

/** Every `here.<word>` in one file, as the sentence it ends up in with `words` filled in. */
function sentences(source: string, words: Words): string[] {
  const file = ts.createSourceFile('x.ts', source, ts.ScriptTarget.Latest, true);
  // `here` is typed `Words`, so the type checker already holds every name read off it to be a key.
  const word = (n: ts.PropertyAccessExpression) => words[n.name.text as keyof Words] as string;
  // Whitespace in code is formatting; the words inside string literals are kept as written.
  const part = (e: ts.Expression) =>
    isHere(e) ? word(e) : '${' + e.getText(file).replace(/\s+/g, ' ') + '}';
  const out: string[] = [];
  const visit = (n: ts.Node) => {
    if (isHere(n)) {
      const t = ts.isTemplateSpan(n.parent) ? n.parent.parent : null;
      out.push(
        t && ts.isTemplateExpression(t)
          ? t.head.text + t.templateSpans.map((s) => part(s.expression) + s.literal.text).join('')
          : word(n)
      );
    }
    ts.forEachChild(n, visit);
  };
  visit(file);
  return out;
}

/** Every server file that names a word, by its path under lib/server, with its sentences. */
function rendered(words: Words): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const name of readdirSync(SERVER, { recursive: true, encoding: 'utf8' })) {
    if (!name.endsWith('.ts')) continue;
    const found = sentences(readFileSync(join(SERVER, name), 'utf8'), words);
    if (found.length) out[name.split(sep).join('/')] = found;
  }
  return out;
}

const mac = rendered(wordsFor('Mac'));
function expected(side: 'mac' | 'pc') {
  const known = Object.fromEntries(
    Object.entries(SITES).map(([f, s]) => [f, s.map((x) => x[side])])
  );
  for (const [name, phrases] of Object.entries(PROMPTS)) {
    assert.equal(mac[name]?.length, phrases.length, name);
    known[name] = phrases.map((phrase, i) => {
      const text = mac[name][i];
      assert.ok(text.includes(phrase), name + ': ' + phrase);
      return side === 'mac'
        ? text
        : text.replaceAll('Mac', 'computer').replaceAll('Finder', 'File Explorer');
    });
  }
  return known;
}

test('on the Mac every server sentence and prompt uses its expected Mac words', () => {
  assert.ok(Object.keys(mac).length > 0, 'found no here.<word> at all: the reader is broken');
  assert.deepEqual(mac, expected('mac'));
});

test('on Linux server messages use computer and the file manager', () => {
  const linux = rendered(wordsFor('computer'));
  const neutral = Object.fromEntries(
    Object.entries(expected('mac')).map(([file, lines]) => [
      file,
      lines.map((line) =>
        line.replace(/\bMac\b/g, 'computer').replace(/\bFinder\b/g, 'your file manager')
      )
    ])
  );
  assert.deepEqual(linux, neutral);
});

test('on a PC the same sentences say computer, Recycle Bin and File Explorer, never Mac', () => {
  const pc = rendered(wordsFor('PC'));
  assert.deepEqual(pc, expected('pc'));
  for (const s of Object.values(pc).flat()) assert.doesNotMatch(s, /\b(Mac|Finder|Trash)\b/, s);
});
