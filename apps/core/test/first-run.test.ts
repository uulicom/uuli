// The first run in one decision: the choice "Read my Mac" makes, the sentence that says it, and
// noting the day after the run when the user said yes to messages and the calendar.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { AccessChoice, RunEvent } from '@uuli/contract';
import type { FeatureId } from '@uuli/platform';
import { quickChoice, readsAsked, readsLine } from '../src/lib/flow/read-my-mac.ts';
import { noteAfterRun } from '../src/lib/server/note-after-run.ts';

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
  test('a first run reads the defaults and every place, with messages and calendar off', () => {
    const c = quickChoice({ data: DATA, can: MAC, answer: null, fullDisk: false });
    assert.equal(c.sources.apps, true);
    assert.equal(c.sources.messages, false);
    assert.equal(c.sources.calendar, false);
    assert.equal(c.deep?.messages, false);
    assert.equal(c.deep?.calendar, false);
    assert.deepEqual(c.folders, ['/home/ada/Documents', '/home/ada/Code']);
    assert.equal(c.deep?.documents, true);
    assert.equal(c.deep?.aiPrompts, true);
    assert.equal(c.deep?.aiTurns, false);
    assert.equal(c.sources.mail, true);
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

  test('names what is read and the AI that gets the summary', () => {
    const c = quickChoice({ data: DATA, can: MAC, answer: { yes: true }, fullDisk: true });
    assert.equal(
      readsLine(c, DATA.agents, MAC_WORDS),
      "Uuli will read your apps, files, browsing, code, messages, mail, calendar and first prompts in your AI sessions on this Mac. It is kept here. To write about you, Claude Code gets a summary and passages from it, other people's messages included, and new lines from your messages and mail as they arrive, to keep your list. You can turn that off in Settings, which lists everything that leaves."
    );
  });

  test('says nothing of the list without messages or mail', () => {
    const c = quickChoice({
      data: DATA,
      can: (id) => id !== 'mail',
      answer: { yes: false },
      fullDisk: true
    });
    assert.equal(
      readsLine(c, DATA.agents, MAC_WORDS),
      "Uuli will read your apps, files, browsing, code and first prompts in your AI sessions on this Mac. It is kept here. To write about you, Claude Code gets a summary and passages from it, other people's messages included. Settings lists everything that leaves."
    );
  });

  test('says nothing leaves only when no AI is picked', () => {
    const c = quickChoice({ data: DATA, can: MAC, answer: { yes: false }, fullDisk: false });
    const line = readsLine({ ...c, agent: undefined }, DATA.agents, MAC_WORDS);
    assert.equal(
      line,
      'Uuli will read your apps, files, browsing, code, mail and first prompts in your AI sessions on this Mac. Nothing leaves it.'
    );
  });

  test('the question names only what this computer can read', () => {
    assert.equal(readsAsked(MAC), 'messages and calendar');
    assert.equal(
      readsAsked((id) => id !== 'calendar'),
      'messages'
    );
  });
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
  const base = { sources: {}, folders: [], agent: { cli: 'claude' as const } };
  assert.deepEqual(connectedPicks(base), { names: true, text: true, files: true, sort: true });
  assert.deepEqual(connectedPicks({ ...base, liveWrites: false }), {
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
  assert.equal(
    off.aiSaves,
    undefined,
    'saving to Uuli is not on this screen and keeps its default'
  );
  assert.equal(off.connectedChosen, '2026-12-10T12:00:00.000Z');
  const on = withConnected(base, connectedPicks(base), at);
  assert.deepEqual([on.aiReadsText, on.liveReads, on.liveWrites], [true, true, true]);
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
