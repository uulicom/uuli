// The first run in one decision: the choice "Read my Mac" makes, the sentence that says it, and
// noting the day after the run only after a separate opt-in.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { AccessChoice, RunEvent } from '@uuli/contract';
import type { FeatureId } from '@uuli/platform';
import {
  withRead,
  withContent,
  withSource,
  PRIVACY_MODES,
  quickChoice,
  readyOptions,
  readsAsked,
  readsLine
} from '../src/lib/flow/read-my-mac.ts';
import { connectionQueue, pickedAgent } from '../src/lib/flow/agent-pick.ts';
import { noteAfterRun } from '../src/lib/server/note-after-run.ts';

test('setup previews each mode and its sharing scope in experience order', () => {
  assert.deepEqual(
    PRIVACY_MODES.map((m) => m.id),
    ['connected', 'balanced', 'private']
  );
  assert.equal(new Set(PRIVACY_MODES.map((m) => m.example)).size, 3);
  for (const mode of PRIVACY_MODES) assert.ok(mode.shared && mode.benefit);
});

test('Connect all keeps the matching order across pages and leaves sign-in and installation to the user', () => {
  const profiles = Array.from({ length: 9 }, (_, index) => ({ key: String(index), agent: {} }));
  const cards = [
    ...profiles,
    profiles[0],
    { key: 'install', agent: { install: true } },
    { key: 'busy', agent: { installing: 'pending' } },
    { key: 'fix', agent: {}, issue: { revision: 'abc' } },
    { key: 'blocked', agent: {}, issue: {} },
    { key: 'login', agent: {}, setup: 'login' }
  ];
  const todo = connectionQueue(cards, { '0': true, '2': true });
  assert.deepEqual(
    todo.map((p) => p.key),
    ['1', '3', '4', '5', '6', '7', '8']
  );
  assert.deepEqual(connectionQueue(cards.slice(7), {}), [profiles[7], profiles[8], profiles[0]]);
});

const source = (kind: string) => ({ kind, label: kind, reads: '', needsPrompt: false });
const DATA = {
  sources: [
    'apps',
    'system',
    'git',
    'browser',
    'files',
    'agents',
    'mail',
    'messages',
    'calendar'
  ].map(source),
  folders: [
    { name: 'Documents', path: '/home/ada/Documents', kind: 'everyday' as const },
    { name: 'Code', path: '/home/ada/Code', kind: 'code' as const, repos: 2 }
  ],
  agents: [
    {
      cli: 'claude' as const,
      label: 'Claude Code',
      path: '/bin/claude',
      profiles: [{ dir: '/home/ada/.claude', label: 'Ada' }]
    }
  ],
  saved: null
} as unknown as Parameters<typeof quickChoice>[0]['data'];
const MAC = () => true;

describe('quickChoice', () => {
  test('a redirected Windows folder needs a choice even in fully connected mode', () => {
    const path = '\\\\Host\\Home\\Downloads';
    const data = {
      ...DATA,
      folders: [
        ...DATA.folders,
        { name: 'Downloads', path, kind: 'everyday' as const, redirected: true }
      ]
    };
    const options = {
      data,
      can: MAC,
      mode: 'connected' as const,
      fullDisk: false,
      answer: { yes: true }
    };
    const first = quickChoice(options);
    assert.ok(!first.folders.includes(path));
    assert.ok(first.folders.includes('/home/ada/Documents'));
    const saved = { ...first, folders: [path] };
    assert.deepEqual(quickChoice({ ...options, data: { ...data, saved } }).folders, [path]);
  });
  test('a first run reads the defaults and every place, with messages and calendar off', () => {
    const c = quickChoice({ data: DATA, can: MAC, answer: null, fullDisk: false });
    assert.equal(c.sources.apps, true);
    assert.equal(c.sources.messages, false);
    assert.equal(c.sources.calendar, false);
    assert.equal(c.deep?.messages, false);
    assert.equal(c.deep?.calendar, false);
    assert.deepEqual(c.folders, ['/home/ada/Documents', '/home/ada/Code']);
    assert.equal(c.deep?.documents, false);
    assert.equal(c.deep?.aiPrompts, false);
    assert.equal(c.deep?.aiTurns, false);
    assert.equal(c.sources.mail, false);
    assert.equal(c.deep?.mailAttachments, false);
    assert.equal(c.agentTools, false);
  });

  test('a saved choice with only a switch in it, and no sources or folders, reads the defaults', () => {
    const data = { ...DATA, saved: { deep: { fullDisk: true } } } as unknown as typeof DATA;
    const c = quickChoice({ data, can: MAC, answer: null, fullDisk: true });
    assert.equal(c.sources.apps, true);
    assert.deepEqual(c.folders, ['/home/ada/Documents', '/home/ada/Code']);
  });

  test('only a yes turns on messages and the calendar', () => {
    const yes = quickChoice({ data: DATA, can: MAC, answer: { yes: true }, fullDisk: true });
    assert.equal(yes.sources.messages, true);
    assert.equal(yes.sources.calendar, true);
    assert.equal(yes.deep?.messages, true);
    assert.equal(yes.deep?.calendar, true);
    assert.equal(yes.deep?.fullDisk, true);
    const no = quickChoice({ data: DATA, can: MAC, answer: { yes: false }, fullDisk: true });
    assert.equal(no.deep?.messages, false);
    assert.equal(no.deep?.calendar, false);
  });

  test('a yes never turns on what this computer cannot read', () => {
    const pc = (id: FeatureId) => !['calendar', 'screenshots', 'mail', 'agents'].includes(id);
    const c = quickChoice({ data: DATA, can: pc, answer: { yes: true }, fullDisk: false });
    assert.equal(c.deep?.messages, true);
    assert.equal(c.deep?.calendar, false);
    assert.equal(c.sources.calendar, false);
    assert.equal(c.sources.mail, false);
    assert.equal(c.deep?.aiPrompts, false);
  });

  test('the first AI found writes the reveal on a first run', () => {
    const c = quickChoice({ data: DATA, can: MAC, answer: null, fullDisk: false });
    assert.deepEqual(c.agent, { cli: 'claude', profileDir: '/home/ada/.claude' });
  });

  test('the welcome choice carries the exact folder or an explicit choice to use no AI', () => {
    const fromWelcome = (agentKey: string) =>
      quickChoice({ data: DATA, can: MAC, answer: null, fullDisk: false, agentKey });
    assert.deepEqual(fromWelcome('codex|/home/ada/.codex-work|team').agent, {
      cli: 'codex',
      profileDir: '/home/ada/.codex-work|team'
    });
    assert.equal(fromWelcome('none').agent, undefined);
  });

  test('a run again keeps what was saved, No AI and the yes included', () => {
    const saved: AccessChoice = {
      sources: { apps: true, git: false, messages: true, calendar: true },
      folders: ['/home/ada/Code'],
      deep: {
        documents: false,
        searches: true,
        aiPrompts: true,
        aiTurns: true,
        fullDisk: false,
        messages: true,
        calendar: true
      }
    };
    const c = quickChoice({ data: { ...DATA, saved }, can: MAC, answer: null, fullDisk: true });
    assert.equal(c.agent, undefined);
    assert.equal(c.sources.git, false);
    assert.deepEqual(c.folders, ['/home/ada/Code']);
    assert.equal(c.deep?.documents, false);
    assert.equal(c.deep?.aiTurns, true);
    assert.equal(c.deep?.messages, true);
    assert.equal(c.deep?.calendar, true);
  });
});

describe('choosing scan contents', () => {
  const initial = quickChoice({
    data: DATA,
    can: MAC,
    answer: { yes: false },
    fullDisk: true,
    mode: 'balanced',
    agentKey: 'claude|/home/ada/.claude'
  });

  test('one action adds only document text, browser history and first prompts', () => {
    const more = withContent(initial, true);
    assert.deepEqual(more, {
      ...initial,
      deep: { ...initial.deep, documents: true, searches: true, aiPrompts: true }
    });
    assert.deepEqual(withContent(more, false), initial);
    assert.equal(more.deep?.messages, false);
    assert.equal(more.deep?.calendar, false);
    assert.equal(more.deep?.mail, false);
    assert.equal(more.deep?.aiTurns, false);
    assert.equal(more.deep?.mailAttachments, false);
    assert.equal(more.agent?.profileDir, '/home/ada/.claude');
    assert.equal(more.liveWrites, false);
  });

  test('all ready options include Mail and the displayed content without changing earlier answers', () => {
    const { all } = readyOptions(initial, true);
    assert.deepEqual(all, {
      ...initial,
      sources: { ...initial.sources, mail: true },
      deep: { ...initial.deep, documents: true, searches: true, aiPrompts: true, mail: true }
    });
    assert.deepEqual(readyOptions(all, true).all, all);
  });

  test('all ready options respect unavailable Mail, custom reads and missing folders', () => {
    assert.deepEqual(readyOptions(initial, false).all, withContent(initial, true));
    for (const custom of [
      withRead(initial, 'searches', true),
      withSource(initial, 'agents', false),
      { ...initial, folders: [] }
    ]) {
      const options = readyOptions(custom, true);
      assert.equal(options.content, false);
      assert.deepEqual(options.all, withRead(custom, 'mail', true));
    }
  });

  test('individual choices survive the shortcut and never restore attachment permission', () => {
    const yes = withRead(initial, 'messages', true);
    const mail = withRead(yes, 'mail', true);
    const more = withContent(mail, true);
    assert.equal(more.sources.mail, true);
    assert.equal(more.sources.messages, true);
    assert.equal(more.sources.calendar, false);
    const prior = { ...more, deep: { ...more.deep!, mailAttachments: true } };
    const off = withRead(prior, 'mail', false);
    assert.equal(off.sources.mail, false);
    assert.equal(off.deep?.mailAttachments, false);
    assert.deepEqual(withRead(off, 'mail', true), more);
  });

  test('switching off a source clears its content and any separate consent for all prompts', () => {
    const more = withContent(initial, true);
    const all = { ...more, deep: { ...more.deep!, aiTurns: true } };
    const off = withSource(all, 'agents', false);
    assert.equal(off.deep?.aiPrompts, false);
    assert.equal(off.deep?.aiTurns, false);
    assert.deepEqual(withContent(off, true), off);
    const dormant = { ...all, sources: { ...all.sources, agents: false } };
    assert.deepEqual(withRead(dormant, 'aiPrompts', true), more);
    assert.equal(withSource(off, 'agents', true).deep?.aiPrompts, false);
    assert.deepEqual(withRead(off, 'aiPrompts', true), more);
    assert.equal(withSource(more, 'files', false).deep?.documents, false);
    assert.equal(withSource(more, 'browser', false).deep?.searches, false);
  });

  test('local AI session history never connects an AI in Private', () => {
    const local = quickChoice({
      data: DATA,
      can: MAC,
      answer: { yes: true },
      fullDisk: false,
      mode: 'private'
    });
    const more = withContent(local, true);
    assert.equal(more.privateMode, true);
    assert.equal(more.agent, undefined);
    assert.equal(more.aiReadsText, false);
    assert.equal(more.sources.messages, true);
    assert.equal(more.sources.calendar, true);
    assert.equal(more.deep?.fullDisk, false);
  });
});

test('running the reveal again keeps the chosen model for that login', () => {
  const agent = { cli: 'codex' as const, profileDir: '/home/ada/.codex', model: 'example-model' };
  const saved = { sources: {}, folders: [], agent };
  assert.deepEqual(
    quickChoice({ data: { ...DATA, saved }, can: MAC, answer: null, fullDisk: false }).agent,
    agent
  );
});

describe('readsLine', () => {
  const MAC_WORDS = { computer: 'Mac' } as const;

  test('only Fully connected proposes tools and deeper reads', () => {
    for (const mode of ['private', 'balanced', 'connected'] as const) {
      const c = quickChoice({ mode, data: DATA, can: MAC, answer: { yes: false }, fullDisk: true });
      assert.equal(!!c.agent, mode !== 'private');
      assert.equal(c.privateMode === true, mode === 'private');
      assert.equal(c.aiReadsText, mode === 'connected');
      assert.equal(c.pillMaskText, mode !== 'connected');
      assert.equal(c.pillSees, mode === 'connected' ? true : undefined);
      assert.equal(c.liveReads, mode === 'connected');
      assert.equal(c.liveWrites, mode === 'connected');
      assert.equal(c.liveCalendar, false, 'respects a declined calendar');
      assert.equal(c.aiSaves, false);
      assert.equal(c.deep?.searches, mode === 'connected');
      assert.equal(c.deep?.mail, mode === 'connected');
      assert.match(
        readsLine(c, DATA.agents, MAC_WORDS),
        mode === 'private'
          ? /reveal stays on this Mac/
          : mode === 'balanced'
            ? /current question and counts/
            : /original passages/
      );
    }
  });

  test('the question names only what this computer can read', () => {
    assert.equal(readsAsked(MAC), 'messages and calendar');
    assert.equal(
      readsAsked((id) => id === 'messages' || id === 'alerts'),
      'chat app alerts'
    );
    assert.equal(
      readsLine({ sources: { messages: true }, folders: [] }, [], {
        computer: 'computer',
        system: 'Windows'
      }),
      'Uuli will read your chat app alerts on this computer. Your reveal stays on this computer.'
    );
    assert.equal(
      readsAsked((id) => id !== 'calendar'),
      'messages'
    );
  });
});

import { linuxDaySource, mayNote } from '../src/lib/flow/day-choice.ts';
test('a Linux inventory alone cannot fill a day and only app access can supply foreground activity', () => {
  const files = { sources: { files: true }, folders: [] };
  assert.equal(linuxDaySource(null), 'none');
  assert.equal(linuxDaySource({ sources: { system: true }, folders: [] }), 'none');
  assert.equal(linuxDaySource(files), 'none');
  assert.equal(linuxDaySource({ ...files, folders: ['/home/peach/Documents'] }), 'other');
  for (const sources of [{ browser: true }, { agents: true }, { apps: true }]) {
    const choice = { sources, folders: [] };
    assert.equal(linuxDaySource(choice), sources.apps ? 'apps' : 'other');
    assert.equal(mayNote(choice, false, 'linux'), false);
    assert.equal(mayNote(choice, true, 'linux'), true);
  }
});
test('noting requires a separate opt-in and a selected, permitted source', () => {
  const choice = {
    sources: { messages: true, calendar: true },
    folders: [],
    deep: {
      documents: false,
      searches: false,
      aiPrompts: false,
      fullDisk: false,
      calendar: true,
      messages: true
    }
  };
  assert.equal(mayNote(choice, false), false);
  assert.equal(mayNote(choice, true), true);
  assert.equal(mayNote({ ...choice, sources: {} }, true), false);
  assert.equal(mayNote({ ...choice, deep: undefined }, true), false);
  assert.equal(mayNote({ ...choice, sources: { calendar: true } }, true), true);
  assert.equal(mayNote(null, true), false);
  const apps = { sources: { apps: true }, folders: [] };
  assert.equal(mayNote(apps, false, 'win32'), false);
  assert.equal(mayNote(apps, true, 'win32'), true);
  assert.equal(mayNote(apps, true, 'darwin'), false);
  assert.equal(mayNote({ ...choice, sources: { calendar: true } }, true, 'win32'), false);
  assert.equal(mayNote({ ...choice, sources: { messages: true } }, true, 'win32'), true);
  assert.equal(mayNote({ ...choice, deep: undefined }, true, 'win32'), false);
});
describe('noteAfterRun', () => {
  const run = () => ({
    done: false,
    events: [] as RunEvent[],
    listeners: new Set<(e: RunEvent) => void>()
  });
  const emit = (r: ReturnType<typeof run>, e: RunEvent) => {
    r.events.push(e);
    for (const l of r.listeners) l(e);
  };

  test('turns noting on once the run is done, not before', async () => {
    const r = run();
    let on = 0;
    noteAfterRun(r, async () => void on++);
    emit(r, { type: 'stage', stage: 'scan', message: 'Looking around' });
    emit(r, { type: 'reveal', reveal: {} as never });
    assert.equal(on, 0);
    emit(r, { type: 'stage', stage: 'done', message: 'Ready' });
    await Promise.resolve();
    assert.equal(on, 1);
    assert.equal(r.listeners.size, 0);
  });

  test('a failed run leaves noting off', () => {
    const r = run();
    let on = 0;
    noteAfterRun(r, async () => void on++);
    emit(r, { type: 'error', message: 'no' });
    r.done = true;
    assert.equal(on, 0);
    assert.equal(r.listeners.size, 0);
  });

  test('a run already finished turns it on at once', () => {
    const r = run();
    r.events.push({ type: 'stage', stage: 'done', message: 'Ready' });
    r.done = true;
    let on = 0;
    noteAfterRun(r, async () => void on++);
    assert.equal(on, 1);
  });
});

test('"Uuli works best fully connected" starts with the sensitive switches on, and its picks go with the choice', async () => {
  const { connectedPicks, withConnected, NONE_CONNECTED, vendorOf, experienceLeft } =
    await import('../src/lib/flow/read-my-mac.ts');
  const base = {
    aiReadsText: true,
    liveReads: true,
    sources: {},
    folders: [],
    agent: { cli: 'claude' as const }
  };
  assert.deepEqual(connectedPicks(base), { names: true, text: true, files: true, sort: true });
  assert.deepEqual(connectedPicks({ ...base, liveReads: false }), {
    names: true,
    text: true,
    files: false,
    sort: true
  });
  const at = new Date('2026-12-10T12:00:00.000Z');
  assert.equal(connectedPicks(base, true, false).names, false, 'keeps a previous opt-out');
  assert.equal(NONE_CONNECTED.names, false);
  const off = withConnected(base, NONE_CONNECTED, at);
  assert.deepEqual([off.aiReadsText, off.liveReads, off.liveWrites], [false, false, false]);
  assert.equal(off.aiSaves, false);
  assert.equal(off.connectedChosen, '2026-12-10T12:00:00.000Z');
  const on = withConnected(base, connectedPicks(base), at);
  assert.deepEqual([on.aiReadsText, on.liveReads, on.liveWrites], [true, true, false]);
  assert.equal(vendorOf('claude'), 'Anthropic');
  assert.equal(vendorOf('codex'), 'OpenAI');
});

test('the meter drops as switches go off', async () => {
  const { experienceLeft } = await import('../src/lib/flow/read-my-mac.ts');
  const all = ['text', 'files', 'sort'] as const;
  assert.equal(
    experienceLeft({ names: true, text: true, files: true, sort: true }, [...all]).words,
    '3 of 3 permissions selected'
  );
  assert.equal(
    experienceLeft({ names: true, text: true, files: false, sort: true }, [...all]).words,
    '2 of 3 permissions selected'
  );
  assert.equal(
    experienceLeft({ names: true, text: true, files: false, sort: false }, [...all]).words,
    '1 of 3 permissions selected'
  );
  const none = experienceLeft({ names: false, text: false, files: false, sort: false }, [...all]);
  assert.equal(none.on, 0);
  assert.equal(none.words, '0 of 3 permissions selected');
  assert.equal(
    experienceLeft({ names: true, text: true, files: true, sort: false }, ['text', 'files']).words,
    '2 of 2 permissions selected',
    'a switch not shown does not count'
  );
});

test('Windows defaults chat alerts only for Fully connected and leaves redirected folders off', async () => {
  const { firstChoice, setupDisclosure } = await import('../src/lib/flow/read-my-mac.ts');
  const shared = { ...DATA.folders[0], path: 'Z:\\Documents', redirected: true };
  const data = { ...DATA, folders: [...DATA.folders, shared] };
  for (const { id: mode } of PRIVACY_MODES) {
    const choice = firstChoice({
      mode,
      os: 'win32',
      data,
      agentKey: mode === 'private' ? 'none' : 'codex|C:\\studio',
      can: (id) => !['mail', 'calendar', 'imessage'].includes(id)
    });
    const summary = (c: AccessChoice) => setupDisclosure(c, undefined, 'Codex', 'Windows');
    assert.equal(choice.folders.includes(shared.path), false);
    assert.equal(choice.deep.messages, mode === 'connected');
    assert.equal(choice.sources.messages, mode === 'connected');
    assert.equal(summary(choice).includes('chat app alerts'), mode === 'connected');
    assert.doesNotMatch(summary(choice), /Messages|Calendar|Mac\b|Apple Mail/);
    const selected = withRead(choice, 'messages', true);
    assert.equal(selected.deep?.messages, true);
    assert.match(summary(selected), /chat app alerts/);
    assert.doesNotMatch(summary(selected), /Messages|Calendar|Mac\b|Apple Mail/);
    const off = withRead(selected, 'messages', false);
    assert.doesNotMatch(summary(off), /chat app alerts/);
    const again = firstChoice({
      mode: 'connected',
      os: 'win32',
      data: { ...data, saved: off },
      agentKey: 'codex',
      can: (id) => id === 'messages'
    });
    assert.equal(again.sources.messages, false);
    assert.equal(again.deep.messages, false);
  }
});

test('Linux presets cannot propose unavailable sources or start day notes automatically', async () => {
  const { firstChoice, setupDisclosure, connectedPicks } =
    await import('../src/lib/flow/read-my-mac.ts');
  for (const { id: mode } of PRIVACY_MODES) {
    const choice = firstChoice({
      data: DATA,
      mode,
      agentKey: mode === 'private' ? 'none' : 'claude|/home/ada/.claude',
      can: (id) => !['messages', 'mail', 'calendar', 'music'].includes(id)
    });
    const summary = setupDisclosure(choice, connectedPicks(choice, false, false), 'Claude Code');
    for (const key of ['messages', 'calendar', 'mail'] as const) {
      assert.equal(choice.sources[key], false);
      assert.equal(choice.deep[key], false);
    }
    assert.equal(choice.aiReadsText, mode === 'connected');
    assert.equal(choice.liveWrites, mode === 'connected');
    assert.equal(choice.liveInstalls, false);
    assert.equal(mayNote(choice, false, 'linux'), false);
    assert.doesNotMatch(summary, /\b(Mac|Messages|Calendar|Mail|music)\b/);
    assert.match(summary, mode === 'private' ? /No AI connected/ : /Claude Code/);
  }
});

test('Get Started names personal sources and the selected profile gets only the proposed sharing', async () => {
  const { firstChoice, setupDisclosure, connectedPicks, withConnected, canStart } =
    await import('../src/lib/flow/read-my-mac.ts');
  assert.match(PRIVACY_MODES[0].benefit, /time and tokens/);
  for (const { id: mode } of PRIVACY_MODES) {
    const c = firstChoice({
      mode,
      agentKey: mode === 'private' ? 'none' : 'codex|/example/studio',
      data: DATA,
      can: MAC
    });
    const picks = connectedPicks(c, false, c.aiReadsText === true);
    const summary = setupDisclosure(c, picks, 'Codex');
    assert.match(summary, /Messages(?: and |, (?:Apple Mail, )?)Calendar/);
    assert.equal(c.deep.messages, true);
    assert.equal(c.deep.calendar, true);
    assert.equal(c.deep.mail, mode === 'connected');
    assert.equal(c.deep.mailAttachments, false);
    assert.equal(c.deep.aiTurns, mode === 'connected');
    assert.equal(c.liveInstalls, false);
    assert.equal(c.liveWrites, mode === 'connected');
    assert.equal(c.aiReadsText, mode === 'connected');
    assert.equal(c.agent?.profileDir, mode === 'private' ? undefined : '/example/studio');
    assert.match(
      summary,
      mode === 'private' ? /No AI connected/ : mode === 'balanced' ? /selected text/ : /passages/
    );
    assert.equal(canStart(c), true);
    assert.equal(canStart({ ...c, sources: {} }), false);
    assert.equal(canStart({ ...c, folders: [], deep: { ...c.deep, documents: true } }), false);
    const adjusted = withRead(withRead(c, 'messages', false), 'mail', true);
    const off = { ...picks, text: false };
    const completed = withConnected(adjusted, off, new Date());
    assert.doesNotMatch(setupDisclosure(completed, off, 'Codex'), /Messages|passages/);
    assert.match(setupDisclosure(completed, off, 'Codex'), /Apple Mail/);
    assert.equal(completed.liveReads, false);
  }
});

test('profile names distinguish duplicate folders on different pages', async () => {
  const { profileName } = await import('../src/lib/flow/agent-pick.ts');
  const dirs = ['/a/first/.codex', '/a/second/.codex', '/home/dev/.codex-work'];
  assert.deepEqual(
    dirs.map((dir) => profileName(dir, dirs)),
    ['first/.codex', 'second/.codex', '.codex-work']
  );
  assert.equal(profileName('', dirs), 'Default profile');
});

test('permission review follows the selected folders and protected sources', async () => {
  const { requiresPermission, selectedFolders } = await import('../src/lib/flow/folder-access.ts');
  const status = {
    fullDisk: false,
    folders: [
      { name: 'Desktop', id: 'desktop', access: 'unknown' },
      { name: 'Documents', id: 'documents', access: 'unknown' }
    ]
  } as const;
  const rows = [...status.folders];
  const choice = { folders: ['/Users/example/Documents/work'], sources: { files: true } };
  assert.deepEqual(selectedFolders(choice, rows), [rows[1]]);
  assert.equal(requiresPermission(choice, { fullDisk: false, folders: rows }), true);
  assert.equal(requiresPermission(choice, { fullDisk: true, folders: rows }), false);
  assert.equal(
    requiresPermission({ ...choice, folders: [] }, { fullDisk: false, folders: rows }),
    false
  );
});

test('Fully connected previews every supported tool and preserves custom exclusions', async () => {
  const { firstChoice, connectedPicks, withConnected, setupDisclosure, canStart } =
    await import('../src/lib/flow/read-my-mac.ts');
  const opts = {
    data: DATA,
    mode: 'connected' as const,
    can: MAC,
    agentKey: 'claude|/home/ada/.claude'
  };
  const base = firstChoice(opts);
  const picks = connectedPicks(base);
  assert.deepEqual(picks, { text: true, files: true, names: true, sort: true });
  const choice = withConnected(base, picks, new Date());
  for (const k of [
    'documents',
    'searches',
    'aiPrompts',
    'aiTurns',
    'messages',
    'calendar',
    'mail'
  ] as const)
    assert.equal(choice.deep?.[k], true, k);
  for (const k of ['liveReads', 'liveWrites', 'liveCalendar', 'agentTools', 'aiReadsText'] as const)
    assert.equal(choice[k], true, k);
  assert.equal(choice.deep?.mailAttachments, false);
  assert.equal(choice.liveInstalls, false);
  const summary = setupDisclosure(choice, picks, 'Claude');
  for (const word of [
    'document text',
    'page titles',
    'URLs',
    'searches',
    'all your AI prompts',
    'edit files',
    'calendar events',
    'connected tools'
  ])
    assert.ok(summary.includes(word), word);
  const off = withConnected(base, { ...picks, text: false }, new Date());
  for (const k of ['liveReads', 'liveWrites', 'liveCalendar', 'agentTools'] as const)
    assert.equal(off[k], false, k);
  const prior = firstChoice({
    ...opts,
    data: { ...DATA, saved: withRead(off, 'aiPrompts', false) }
  });
  assert.equal(prior.deep.aiTurns, false);
  assert.equal(prior.liveWrites, false);
  assert.equal(prior.agentTools, false);
  const none = firstChoice({ ...opts, data: { ...DATA, folders: [] } });
  assert.equal(none.deep.documents, false);
  assert.equal(canStart(none), true);
});

test('HUD window sharing respects customization and existing profiles', async () => {
  const { firstChoice, connectedPicks, withConnected, setupFooter, NONE_CONNECTED } =
    await import('../src/lib/flow/read-my-mac.ts');
  const opts = { data: DATA, mode: 'connected' as const, can: MAC, agentKey: 'codex|/demo' };
  const fresh = firstChoice(opts);
  const picks = connectedPicks(fresh);
  const off = { ...fresh, pillSees: false };
  assert.equal(withConnected(fresh, picks, new Date()).pillSees, true);
  assert.equal(withConnected(off, picks, new Date()).pillSees, false);
  assert.equal(withConnected(fresh, NONE_CONNECTED, new Date()).pillSees, false);
  assert.doesNotMatch(setupFooter(off, picks, 'Windows'), /front window/);
  for (const pillSees of [undefined, false, true]) {
    const saved = { ...fresh, pillSees };
    assert.equal(firstChoice({ ...opts, data: { ...DATA, saved } }).pillSees, pillSees);
  }
});

test('the onboarding footer names this computer, the selected AI and only enabled sources and actions', async () => {
  const { firstChoice, connectedPicks, setupFooter } =
    await import('../src/lib/flow/read-my-mac.ts');
  const opts = { data: DATA, mode: 'connected' as const, can: MAC, agentKey: 'codex|/demo' };
  const mac = firstChoice(opts);
  assert.equal(
    setupFooter(mac, connectedPicks(mac), 'macOS'),
    'Your index stays on your Mac. Sharing diagnostics with Uuli is optional. To answer your questions and keep your tasks current, Uuli indexes your apps, documents, browser history, messages, mail, calendar, and AI chats locally. When you ask for help or sort new messages, Codex only receives the relevant context, names, and files needed for that request, and only edits files, updates your calendar, or uses connected tools with your approval. When you ask from the HUD, Codex can receive a screenshot of the entire front window, including covered areas, or the current screen when no window is focused. Text is shared as shown unless you turn on masking in HUD settings.'
  );
  const picks = connectedPicks(mac);
  let pending = mac;
  for (const [cli, label] of [
    ['agy', 'Antigravity'],
    ['grok', 'Grok Build'],
    ['lmstudio', 'LM Studio'],
    ['ollama', 'Ollama'],
    ['claude', 'Claude Code'],
    ['codex', 'Codex']
  ]) {
    pending = { ...pending, agent: pickedAgent(cli + '|/demo', pending.agent) };
    const footer = setupFooter(pending, picks, 'macOS');
    assert.ok(footer.includes(label + ' only receives'), footer);
    assert.equal(footer.includes('Codex'), cli === 'codex');
  }
  for (const system of ['Windows', 'Linux']) {
    const choice = firstChoice({
      ...opts,
      agentKey: 'claude|/demo',
      can: (id) =>
        !['mail', 'calendar', 'imessage'].includes(id) &&
        (id !== 'messages' || system === 'Windows')
    });
    const text = setupFooter(choice, connectedPicks(choice), system);
    assert.match(text, /^Your index stays on your Computer\./);
    assert.match(text, /Claude Code only receives/);
    assert.doesNotMatch(text, /Mac|calendar|mail|Codex/);
    assert.equal(text.includes('chat app alerts'), system === 'Windows');
    assert.equal(text.includes('sort new messages'), system === 'Windows');
  }
});
