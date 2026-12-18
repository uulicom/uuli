import assert from 'node:assert/strict';
import { seedBeliefs } from './claims-seed.ts';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import type { AccessChoice, Guardrail } from '@uuli/contract';
import type { Keeper } from '../src/lib/server/watch/keepers.ts';
import type { WatchState } from '../src/lib/server/watch/state.ts';
import { calendarDb } from './calendar-db.ts';
import { useThrowawayHome } from './home.ts';
import { ownAxes } from './fake-embed.ts';

const dir = useThrowawayHome('guards');
process.env.UULI_SCAN_HOME = join(dir, 'home');

const { useCliRunner } = await import('../src/lib/server/ai/run.ts');
const { fakeCli } = await import('./fake-cli.ts');

// A stand-in for the embedding model: each new text gets its own direction, so no two texts are
// alike by meaning and only the secrets check decides.
const fakeEmbedder = ownAxes();
before(async () => (await import('@uuli/models')).useEmbedder(fakeEmbedder));
// Every topic is switched on, as a user who turned them all on has them: a topic is for the user's
// AI to apply, so none of them holds a line here; only the secrets check does.
before(async () => {
  const { topicsOn } = await import('./topics-on.ts');
  await topicsOn(await (await import('@uuli/memory')).memory());
});

const userNeverStore = (phrase: string): Guardrail => ({
  id: `own:${phrase}`,
  kind: 'never_store',
  phrase,
  builtin: false,
  enabled: true
});

// "Searches and pages" off and on, with an AI chosen, so the panel and the Change box would ask it.
const titlesOff: AccessChoice = {
  aiReadsText: true,
  sources: {},
  folders: [],
  agent: { cli: 'claude' },
  deep: { documents: false, searches: false, aiPrompts: false, fullDisk: false }
};
const titlesOn: AccessChoice = { ...titlesOff, deep: { ...titlesOff.deep!, searches: true } };

/**
 * Installs a stand-in for the user's AI app that answers `value` and starts no shell or CLI.
 * `prompts` is what each recorded run was sent on stdin, which for Claude is the prompt;
 * `systems` is each run's system text, which Claude takes as an argument.
 */
function fakeAI(value: unknown) {
  const { runner, runs } = fakeCli(() => ({ value }));
  useCliRunner(runner);
  return {
    get prompts() {
      return runs.map((run) => run.input);
    },
    get systems() {
      return runs.map(
        (run) => run.chatInput?.system ?? run.args[run.args.indexOf('--system-prompt') + 1]
      );
    }
  };
}

const VS_CODE = 'com.microsoft.VSCode';
const CHROME = 'com.google.Chrome';

// Calendar's events start an hour after this file loads, so every read of them gives the same ids.
const IN_AN_HOUR = new Date(Date.now() + 3_600_000);
const CALENDAR_ON: AccessChoice = {
  sources: {},
  folders: [],
  deep: { documents: false, searches: false, aiPrompts: false, fullDisk: false, calendar: true }
};

test("a calendar event is not noted when its title looks secret; a rule of the user's own drops nothing", async () => {
  const { memory } = await import('@uuli/memory');
  const { calendarSource } = await import('../src/lib/server/sources/calendar.ts');
  const { readSource } = await import('../src/lib/server/sources/read.ts');
  calendarDb(process.env.UULI_SCAN_HOME!, [
    { title: 'Therapy with Dr Lee', at: IN_AN_HOUR },
    { title: 'Studio standup', at: IN_AN_HOUR },
    // The shape of an AWS access key (AWS's own documented example), so only the secret check sees it.
    { title: 'Rotate AKIA' + 'IOSFODNN7EXAMPLE', at: IN_AN_HOUR }
  ]);
  const mem = await memory();
  await mem.saveGuardrail(userNeverStore('therapy'));
  await mem.setSetting('access', CALENDAR_ON);
  await readSource(calendarSource, { now: new Date(), processors: [] });
  const logged = await mem.events({ kinds: ['calendar-event'] });
  assert.deepEqual(logged.map((e) => e.body.title).sort(), [
    'Studio standup',
    'Therapy with Dr Lee'
  ]);
});

// The panel's three buttons, each with a selection and with none. A draft or an explanation is
// about what the user selected; a question needs no selection.
const PANEL_MODES = ['draft', 'explain', 'ask'] as const;
const SLACK = { app: 'Slack', bundle: 'com.tinyspeck.slackmacgap' };

test('with nothing selected the panel asks for a selection and never drafts or explains', async () => {
  const { memory } = await import('@uuli/memory');
  const { overlayAsk, SELECT_FIRST } = await import('../src/lib/server/overlay.ts');
  const mem = await memory();
  await mem.setSetting('access', titlesOff);
  // Someone else's newest message in that app, which a panel with nothing selected never answers.
  await mem.db.query(
    `insert into moments (id, at, source, app, kind, title, detail, who) values
     ('m-pears', now(), 'messages', 'Slack', 'alert', 'Marco', 'the pears are ripe, send the crates', 'Marco')`
  );
  const ai = fakeAI({ text: 'ok' });

  const answers = [];
  for (const mode of PANEL_MODES)
    answers.push(await overlayAsk(mode, SLACK, mode === 'ask' ? 'What is due?' : undefined));

  assert.deepEqual(answers, [{ error: SELECT_FIRST }, { error: SELECT_FIRST }, { text: 'ok' }]);
  assert.equal(ai.prompts.length, 1, 'only the question reached the AI');
  assert.match(ai.prompts[0], /Nothing was selected\./);
  assert.doesNotMatch(ai.prompts[0], /pears|Marco/);
});

test('with a selection the panel drafts, explains and answers, sending the selection as picked and holding a window title with a secret', async () => {
  const { memory } = await import('@uuli/memory');
  const { overlayAsk } = await import('../src/lib/server/overlay.ts');
  await (await memory()).setSetting('access', titlesOff);
  const ai = fakeAI({ text: 'ok' });
  // The selection is the user's own pick, so it goes as given; the window title passes the gate,
  // whose secrets check holds a door code.
  const ctx = { ...SLACK, window: 'Door code 4471', selection: 'what my dentist said' };

  const answers = [];
  for (const mode of PANEL_MODES)
    answers.push(await overlayAsk(mode, ctx, mode === 'ask' ? 'What is this?' : undefined));

  assert.deepEqual(answers, [{ text: 'ok' }, { text: 'ok' }, { text: 'ok' }]);
  assert.equal(ai.prompts.length, PANEL_MODES.length);
  for (const prompt of ai.prompts) {
    assert.ok(prompt.includes('What they selected:\n"""what my dentist said"""'), prompt);
    assert.match(prompt, /Where they are: Slack\n/);
    assert.doesNotMatch(prompt, /4471/);
  }
});

test('the panel sends what the user selected, and what they told Uuli passes every built-in topic', async () => {
  const { memory } = await import('@uuli/memory');
  const { overlayAsk } = await import('../src/lib/server/overlay.ts');
  const mem = await memory();
  await mem.setSetting('access', titlesOff);
  // Two things the user told Uuli, which recall sends whatever the question: their own words, so
  // the built-in health list holds neither.
  const told = (id: string, statement: string) => ({
    id,
    statement,
    about: [],
    kind: 'trait' as const,
    confidence: 'high' as const,
    status: 'confirmed' as const,
    evidence: [],
    since: '2026-11-01T00:00:00.000Z',
    lastConfirmed: '2026-11-01T00:00:00.000Z',
    receipts: [],
    by: 'you'
  });
  await seedBeliefs([
    told('you:knee', 'Recovering from knee surgery until March'),
    told('you:short', 'Likes short replies')
  ]);
  const ai = fakeAI({ text: 'ok' });

  const selection = "Mum's surgery is Tuesday, can you pick her up?";
  const answer = await overlayAsk('draft', { ...SLACK, selection });
  await mem.db.query(`delete from claims where handle in ('you:knee', 'you:short')`);

  assert.deepEqual(answer, { text: 'ok' });
  assert.ok(ai.prompts[0].includes(selection), ai.prompts[0]);
  assert.match(ai.prompts[0], /Likes short replies/);
  assert.match(ai.prompts[0], /knee surgery/);
});

test('with "Searches and pages" off the panel prompt carries no browser window title, nor one from an app it cannot name', async () => {
  const { memory } = await import('@uuli/memory');
  const { overlayAsk } = await import('../src/lib/server/overlay.ts');
  const mem = await memory();
  const ai = fakeAI({ text: 'ok' });
  const ask = (ctx: { app: string; bundle?: string }) =>
    overlayAsk('ask', { ...ctx, window: 'Flights to Lisbon' }, 'What is this?');

  await mem.setSetting('access', titlesOff);
  await ask({ app: 'Google Chrome', bundle: CHROME });
  await ask({ app: 'Google Chrome' });
  await ask({ app: 'Code', bundle: VS_CODE });
  await mem.setSetting('access', titlesOn);
  await ask({ app: 'Google Chrome', bundle: CHROME });
  await ask({ app: 'Google Chrome' });

  const titled = ai.prompts.map((p) => p.includes('"Flights to Lisbon"'));
  assert.deepEqual(titled, [false, false, true, true, true]);
});

test('the Change box asks the AI once about an item it may see, and never about a hidden one or without an AI', async () => {
  const { memory } = await import('@uuli/memory');
  const { editKeeper } = await import('../src/lib/server/watch/edit.ts');
  const mem = await memory();
  await mem.db.query(
    `insert into keepers (id, kind, title, detail, who, found) values
     ('k-deck', 'ask', 'Send the deck', 'Can you send the deck by Friday?', 'Marco', now()),
     ('k-code', 'ask', 'Reply to Sam', 'Can you text me the gate code 4471?', 'Sam', now())`
  );
  // Change… moves and rewords; who agreed is the list's own buttons' (chat-edits-the-list.md).
  const ai = fakeAI({
    due: '2026-11-27',
    clearDue: false,
    title: null,
    commit: null,
    status: null,
    said: 'Due Fri 27 Nov.'
  });
  const now = new Date(2026, 10, 19, 10, 0, 0);

  await mem.setSetting('access', titlesOff);
  const onIt = await editKeeper('k-deck', 'It moved to next Friday', now);
  assert.ok('undo' in onIt && onIt.undo, 'a change that changed something answers its Undo');
  assert.deepEqual(onIt, { ok: true, said: 'Due Fri 27 Nov.', undo: onIt.undo });
  assert.equal(ai.prompts.length, 1);
  // The user did not type this title, so it goes as someone else's words.
  assert.match(
    ai.prompts[0],
    /The item \(ask\), from Marco:\s*<their_words_[0-9a-f]+>Send the deck</
  );
  assert.match(ai.prompts[0], /What they say changed: "It moved to next Friday"/);

  await editKeeper('k-code', 'It moved to next Friday', now);
  assert.equal(ai.prompts.length, 1, 'an item with a secret is never sent');

  await mem.setSetting('access', { ...titlesOff, agent: undefined });
  await editKeeper('k-deck', 'done', now);
  assert.equal(ai.prompts.length, 1, 'no AI chosen, the fake runner recorded no run');
});

test("the watcher's sweep never notes a secret-looking project; a rule of the user's own drops nothing", async () => {
  const { memory } = await import('@uuli/memory');
  const { sweepNow } = await import('../src/lib/server/watch/sweep.ts');
  calendarDb(process.env.UULI_SCAN_HOME!, [
    { title: 'Therapy with Dr Lee', at: IN_AN_HOUR },
    { title: 'Studio standup', at: IN_AN_HOUR }
  ]);
  // Claude Code's log folders: one project a rule names, one whose name looks like a key, one more.
  const projects = join(process.env.UULI_SCAN_HOME!, '.claude', 'projects');
  const secret = 'q7Zp2Lk9Xv4Tm8Rb3Nw6Yh1J';
  for (const project of ['quietproject', secret, 'orchard']) {
    const folder = join(projects, `-Users-pat-code-${project}`);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'a.jsonl'), '{}\n');
  }
  const mem = await memory();
  await mem.saveGuardrail(userNeverStore('therapy'));
  await mem.saveGuardrail(userNeverStore('quietproject'));
  await mem.setSetting('access', {
    aiReadsText: true,
    sources: { browser: false, agents: true },
    folders: [],
    deep: { documents: false, searches: false, aiPrompts: false, fullDisk: false, calendar: true }
  });
  // Sorting off by the user's own choice: it is on by default, and the sweep's item reads would
  // reach the fake AI while a later test counts its calls.
  await mem.setSetting('watch', {
    on: true,
    pausedUntil: null,
    aiSort: false,
    aiSortChosen: true
  } satisfies WatchState);

  assert.notEqual(await sweepNow(), null);
  const r = await mem.db.query<{ title: string }>(
    `select title from moments where source = 'calendar'`
  );
  assert.deepEqual(r.rows.map((m) => m.title).sort(), ['Studio standup', 'Therapy with Dr Lee']);
  const agents = (
    await mem.db.query<{ title: string }>(`select title from moments where source = 'agents'`)
  ).rows.map((m) => m.title);
  assert.ok(agents.includes('AI coding session in orchard'), 'the sweep noted AI sessions');
  assert.ok(agents.includes('AI coding session in quietproject'), 'a rule drops nothing');
  assert.deepEqual(
    agents.filter((t) => t.includes(secret)),
    []
  );
});

// The Change box's answer when the AI only moves the date.
const MOVED = {
  due: null,
  clearDue: false,
  title: null,
  commit: null,
  status: null,
  said: 'Moved.'
};

/** One list item as stored, and how many events the log holds. */
async function keeperAndLog(id: string) {
  const { memory } = await import('@uuli/memory');
  const mem = await memory();
  const row = (await mem.db.query<Keeper>(`select * from keepers where id = $1`, [id])).rows[0];
  return { row, events: (await mem.events()).length };
}

test("a Change on someone else's item, with tools allowed, tells the AI its tools are off for this item", async () => {
  const { memory } = await import('@uuli/memory');
  const { editKeeper, TOOLS_OFF_FOR_ITEM } = await import('../src/lib/server/watch/edit.ts');
  const { remember } = await import('../src/lib/server/watch/keepers.ts');
  const mem = await memory();
  await mem.db.query(
    `insert into keepers (id, kind, title, detail, who, found)
     values ('k-slides', 'ask', 'Share the slides', 'Can you share the slides?', 'Ines', now())`
  );
  const mine = await remember(mem.db, 'Book the ferry', { typed: true });
  assert.ok(mine.ok);
  const ai = fakeAI(MOVED);
  const now = new Date(2026, 10, 19, 10, 0, 0);

  await mem.setSetting('access', { ...titlesOff, agentTools: true });
  await editKeeper('k-slides', 'put it in my calendar for Friday', now);
  await editKeeper(mine.id, 'put it in my calendar for Friday', now);
  await mem.setSetting('access', titlesOff);
  await editKeeper('k-slides', 'put it in my calendar for Friday', now);

  assert.deepEqual(
    ai.systems.map((system) => system.includes(TOOLS_OFF_FOR_ITEM)),
    [true, false, false],
    "told only when tools are allowed and the item's words are someone else's"
  );
});

test('a Change whose words the secret check holds stores nothing and never reaches the AI', async () => {
  const { memory } = await import('@uuli/memory');
  const { editKeeper } = await import('../src/lib/server/watch/edit.ts');
  const mem = await memory();
  await mem.db.query(
    `insert into keepers (id, kind, title, detail, who, found)
     values ('k-tiles', 'ask', 'Order the tiles', 'Can you order the tiles?', 'Noor', now())`
  );
  const ai = fakeAI(MOVED);
  const now = new Date(2026, 10, 19, 10, 0, 0);
  const before = await keeperAndLog('k-tiles');

  await mem.setSetting('access', { ...titlesOff, agentTools: true });
  assert.deepEqual(
    await editKeeper('k-tiles', 'moved to Friday, key sk-test-4f9a8b7c6d5e4f3a2b1c', now),
    { ok: false, held: 'credentials' }
  );
  await mem.setSetting('access', { ...titlesOff, agent: undefined });
  assert.deepEqual(
    await editKeeper('k-tiles', 'moved to Friday, token sk-test-9a8b7c6d5e4f3a2b1c0d', now),
    {
      ok: false,
      held: 'credentials'
    }
  );

  assert.equal(ai.prompts.length, 0, 'a held instruction never reaches the AI or a tool');
  assert.deepEqual(await keeperAndLog('k-tiles'), before, 'nothing stored, nothing logged');
});

test('a Change whose AI-written title or line the secret check holds stores nothing', async () => {
  const { memory } = await import('@uuli/memory');
  const { editKeeper } = await import('../src/lib/server/watch/edit.ts');
  const mem = await memory();
  await mem.db.query(
    `insert into keepers (id, kind, title, detail, who, found)
     values ('k-vase', 'ask', 'Pick up the vase', 'Can you pick up the vase?', 'Noor', now())`
  );
  await mem.setSetting('access', titlesOff);
  const now = new Date(2026, 10, 19, 10, 0, 0);
  const before = await keeperAndLog('k-vase');

  const titled = fakeAI({
    ...MOVED,
    title: 'Pick up the vase, key sk-test-9a8b7c6d5e4f3a2b1c0d',
    said: 'Renamed it.'
  });
  assert.deepEqual(await editKeeper('k-vase', "it's the one by the back door now", now), {
    ok: false,
    held: 'credentials'
  });
  assert.equal(titled.prompts.length, 1, 'the instruction was clean, so the AI was asked');

  fakeAI({ ...MOVED, said: 'Moved. Your key sk-test-4f9a8b7c6d5e4f3a2b1c is noted.' });
  assert.deepEqual(await editKeeper('k-vase', 'moved to Friday', now), {
    ok: false,
    held: 'credentials'
  });

  assert.deepEqual(await keeperAndLog('k-vase'), before, 'nothing stored, nothing logged');
});

test('a clean Change stores its words and the new title, and logs no event of its own', async () => {
  const { memory } = await import('@uuli/memory');
  const { editKeeper } = await import('../src/lib/server/watch/edit.ts');
  const mem = await memory();
  await mem.db.query(
    `insert into keepers (id, kind, title, detail, who, found)
     values ('k-lamp', 'ask', 'Fix the lamp', 'Can you fix the lamp?', 'Noor', now())`
  );
  await mem.setSetting('access', titlesOff);
  // Change… rewords and moves; "I'll do it" is the list's own button (chat-edits-the-list.md).
  fakeAI({ ...MOVED, title: 'Fix the desk lamp', commit: true, said: 'Renamed it.' });
  const now = new Date(2026, 10, 19, 10, 0, 0);
  const before = await keeperAndLog('k-lamp');

  const renamed = await editKeeper('k-lamp', "it's the desk lamp, I'll do it", now);
  assert.ok('undo' in renamed && renamed.undo, 'a change that changed something answers its Undo');
  assert.deepEqual(renamed, {
    ok: true,
    said: 'Renamed it.',
    undo: renamed.undo
  });
  const after = await keeperAndLog('k-lamp');
  assert.equal(after.row.title, 'Fix the desk lamp');
  assert.equal(after.row.committed, false, 'Change… never takes an item on');
  assert.deepEqual(after.row.history.at(-1), {
    at: now.toISOString(),
    change: `You told Uuli: "it's the desk lamp, I'll do it". Renamed it.`
  });
  assert.equal(after.events, before.events, 'a Change adds no event to the log');
});

test("the door's judgment, writing nothing, refuses what the door refuses to log for the user's own words, a secret alone", async () => {
  const { memory } = await import('@uuli/memory');
  const { judge } = await import('../src/lib/server/core/door.ts');
  const { logYou, YOU } = await import('../src/lib/server/you.ts');
  await (await memory()).saveGuardrail(userNeverStore('marigold'));
  const cases: [string, string | null][] = [
    // A never-store rule of the user's own is a topic now: it drops nothing.
    ['plant the marigold bed', null],
    ['key sk-test-4f9a8b7c6d5e4f3a2b1c', 'credentials'],
    ['water the ferns', null]
  ];
  for (const [text, category] of cases) {
    const judged = await judge(YOU, { text });
    const logged = await logYou('remember', { text });
    assert.equal(judged.action === 'drop' ? (judged.category ?? 'custom') : null, category, text);
    assert.equal(logged.id === null ? logged.withheld[0]?.category : null, category, text);
  }
});
