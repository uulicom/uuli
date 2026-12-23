// The lean turn (docs/decisions/2026-12-09_a-chat-gets-the-question-a-map-and-the-tools.md): a chat
// question whose AI has Uuli's tools is sent the date, the core, a map of what Uuli keeps and the
// question, whatever it says, and looks the rest up. The map is counts and days, never a stored
// word. An AI with no tools keeps recall. Every item, page and message is made up.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { useEmbedder } from '@uuli/models';
import { ownAxes } from './fake-embed.ts';
import { useThrowawayHome } from './home.ts';
import { anyWording, forAll, freshSeed } from './property/gen.ts';

useThrowawayHome('lean-turn', { scan: true, closeMemory: true });
before(() => useEmbedder(ownAxes()));
after(() => useEmbedder(null));

const { memory } = await import('@uuli/memory');
const { chatPrompt } = await import('../src/lib/server/ask.ts');
const { HEADINGS } = await import('../src/lib/server/recall/prompt.ts');
const { MAP_HEADING, storedMap } = await import('../src/lib/server/live/map.ts');

/** Words that stand only in what Uuli keeps, so a prompt that holds one sent something kept. */
const KEPT_WORDS = ['quollbridge', 'marrowfen', 'tindlewick'];

const ACCESS = {
  aiReadsText: true,
  sources: { messages: true, browser: true },
  folders: [],
  agent: { cli: 'claude' as const },
  deep: { documents: false, searches: true, aiPrompts: false, fullDisk: false, messages: true },
  liveReads: true
};

before(async () => {
  const mem = await memory();
  await mem.setSetting('access', ACCESS);
  await mem.db.query(`insert into keepers (id, kind, title, who) values ($1, 'ask', $2, $3)`, [
    'k:lean',
    'Oil the quollbridge hinges',
    'Ines Varga'
  ]);
  await mem.upsertPassages([
    {
      id: 'page-lean:0',
      source: 'browser',
      kind: 'page',
      item: 'page-lean',
      title: 'Marrowfen walking routes',
      text: 'Marrowfen walking routes, with the tindlewick loop',
      at: '2026-11-19T10:00:00Z'
    },
    {
      id: 'msg-lean:0',
      source: 'messages',
      kind: 'message',
      item: 'messages:lean',
      title: 'Ines Varga',
      text: 'The tindlewick key is under the marrowfen pot',
      at: '2026-11-20T09:00:00Z',
      who: 'Ines Varga',
      from_me: false
    }
  ]);
});

/** Whether a prompt carries a section under `heading`: a block that opens with it. */
const hasSection = (text: string, heading: string): boolean =>
  text.startsWith(`${heading}:\n`) || text.includes(`\n\n${heading}:\n`);

/** Recall's sections a lean prompt never carries: the AI asks for them with a tool. */
const GUESSED = [
  HEADINGS.list,
  HEADINGS.day,
  HEADINGS.apps,
  HEADINGS.ahead,
  HEADINGS.memory,
  HEADINGS.passages,
  HEADINGS.believes,
  HEADINGS.topics,
  HEADINGS.ranked,
  HEADINGS.cares,
  HEADINGS.buckets
];

test('a lean turn sends the date, the map and the question, whatever the question says', async () => {
  await forAll(freshSeed(), 12, anyWording, async (question) => {
    const p = await chatPrompt({ question, chat: 'lean-chat' });
    const headed = GUESSED.filter((h) => hasSection(p.text, h));
    if (headed.length) return `recall's sections went: ${headed.join(', ')}`;
    if (!p.text.includes(MAP_HEADING)) return 'no map';
    if (!p.text.startsWith('Today: ')) return 'no date first';
    if (!p.text.endsWith(`Question: ${question}`)) return 'the question is not last';
    const sent = KEPT_WORDS.filter((w) => p.text.toLowerCase().includes(w));
    return sent.length ? `kept words went: ${sent.join(', ')}` : true;
  });
});

test('the question sent to an AI describes the actual computer', async () => {
  const name =
    process.platform === 'darwin' ? 'Mac' : process.platform === 'win32' ? 'PC' : 'computer';
  const prompt = await chatPrompt({ question: 'What did I work on last week?', chat: 'lean-chat' });
  assert.ok(prompt.text.includes('What Uuli keeps on this ' + name + ' ('));
  if (process.platform === 'linux')
    assert.doesNotMatch(prompt.text, /\b(Mac|macOS|Finder|Keychain)\b/);
});

test('the map is counts and days, never a word of what is kept', async () => {
  const map = await storedMap({
    access: ACCESS,
    reach: { files: false, calendar: false, messages: true, history: true }
  });
  assert.ok(typeof map === 'object' && 'lines' in map);
  const text = map.lines.join('\n');
  for (const w of KEPT_WORDS) assert.ok(!text.toLowerCase().includes(w), w);
  assert.match(text, /^Messages: 1, 2026-11-20 \(search_messages\)$/m);
  assert.match(text, /^Pages they read: 1, 2026-11-19 \(search_memory, search_history\)$/m);
  assert.match(text, /^Their list: 1 open \(list_items\)$/m);
  assert.match(
    text,
    /^Collection off \(Settings > Sources & folders > What Uuli has read\): mail, calendar, document text,/m
  );
});

test('a chat with live access off or not yet chosen gets the map; a standalone question keeps recall', async () => {
  const mem = await memory();
  for (const liveReads of [false, undefined]) {
    await mem.setSetting('access', { ...ACCESS, liveReads });
    const off = await chatPrompt({ question: 'what is on my list?', chat: 'lean-chat' });
    assert.ok(off.text.includes(MAP_HEADING));
    assert.ok(!GUESSED.some((h) => hasSection(off.text, h)));
    for (const word of KEPT_WORDS) assert.ok(!off.text.toLowerCase().includes(word), word);
    assert.match(off.text, /^Messages: 1, 2026-11-20 \(search_memory\)$/m);
    assert.doesNotMatch(off.text, /\b(read_calendar|search_messages|search_history|read_file)\b/);
  }
  await mem.setSetting('access', ACCESS);
  const noChat = await chatPrompt({ question: 'what is on my list?' });
  assert.ok(hasSection(noChat.text, HEADINGS.list), 'recall sends the list');
});
