// The gate every line leaving the Mac passes through. The rows live in gate-rows/, one file per
// group of exits; this runner sets a throwaway home first, then loads every row file, and holds
// the rows that run over every exit. Every name is made up.
import '../../../packages/platform/test/mac-fixtures.ts';
import assert from 'node:assert/strict';
import { calendarFromNodes, nodesAsCalendar } from './claims-seed.ts';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import type { Exit } from '../src/lib/server/gate/types.ts';

const root = mkdtempSync(join(tmpdir(), 'uuli-gate-'));
const savedEnv = { HOME: process.env.HOME, UULI_HOME: process.env.UULI_HOME };
process.env.HOME = join(root, 'home');
process.env.UULI_HOME = join(root, 'uuli');
mkdirSync(process.env.HOME, { recursive: true });
// Nothing here scans, but a scan would read this made-up home, never the developer's.
process.env.UULI_SCAN_HOME = process.env.HOME;
process.env.UULI_NO_WATCH = '1';

const core = await import('./gate-rows/core.ts');
const groups = await Promise.all(
  ['chat', 'mcp', 'background', 'writing'].map(
    async (g) => [g, (await import(`./gate-rows/${g}.ts`)).builders] as const
  )
);
const { AI_PURPOSES, LIVE_TOOLS, MCP_TOOLS } = await import('../src/lib/server/ai/purposes.ts');
const { EXITS } = await import('../src/lib/server/gate/index.ts');
const { embed } = await import('@uuli/models');
const { chatPrompt } = await import('../src/lib/server/ask.ts');
const { panelPrompt } = await import('../src/lib/server/overlay.ts');
const { openGate } = await import('../src/lib/server/gate/index.ts');
const { maySayNode } = await import('../src/lib/server/gate/calendar.ts');
const { draft } = await import('./gate-rows/chat.ts');
const { editKeeper } = await import('../src/lib/server/watch/edit.ts');
const { prepareReply } = await import('../src/lib/server/ready/index.ts');
const { forgetOwnerNames } = await import('../src/lib/server/owner.ts');
const { call, met } = await import('./gate-rows/mcp.ts');
const { handleLocalMcp } = await import('../src/lib/server/live/server.ts');
const { closeTurn, openTurn } = await import('../src/lib/server/live/turn.ts');
const { FINE, HELD, access, install, mem, sayRule } = core;

const builders = { ...core.BUILDERS };
test('handoff tools seal file passages and record only the gated result', async () => {
  await sayRule('garden fence');
  for (const name of [
    'spawn_worker',
    'message_worker',
    'check_workers',
    'control_workers',
    'request_access_review',
    'handoff_status',
    // Retained exit policies also apply to historical handoff records.
    'handoff_work',
    'start_chats',
    'workflow_plan',
    'team_message',
    'reply_to_worker',
    'manage_handoffs',
    'report_handoff',
    'report_blocker',
    'escalate_to_user'
  ] as const) {
    const exit = ('live:' + name) as Exit;
    const { row, sent } = await builders[exit]([FINE]);
    assert.equal(row.purpose, exit);
    assert.match(sent, /their_words_/);
    assert.ok(sent.includes(FINE));
    assert.ok(!JSON.stringify(row).includes(FINE));
  }
});
test('local handoff endpoint scopes questions and reports to the active child', async () => {
  const { workers } = await import('../src/lib/server/workflows/active.ts');
  const { track, trackedWorker } = await import('./workflow-fixture.ts');
  const parent = crypto.randomUUID(),
    child = crypto.randomUUID();
  await mem.db.query("insert into chats(id,title) values($1,'Parent'),($2,'Worker')", [
    parent,
    child
  ]);
  const ids = await track(mem.db, {
    parent,
    child,
    batch: crypto.randomUUID(),
    target: { cli: 'claude', profileId: 'fixture', mode: 'plan' },
    title: 'Fixture',
    brief: 'Design',
    isolated: false
  });
  const worker: import('../src/lib/server/workflows/active.ts').Worker = await trackedWorker(
    mem.db,
    ids
  );
  workers.set(child, worker);
  const agent = { cli: 'claude' as const };
  const turn = openTurn({
    agent,
    chat: child,
    access: { sources: {}, folders: [], agent, liveReads: true },
    firstLine: 1,
    now: new Date()
  })!;
  async function invoke(name: string, args: object) {
    const res = await handleLocalMcp(
      new Request('http://127.0.0.1/mcp/local', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          authorization: 'Bearer ' + turn.token,
          'mcp-protocol-version': '2025-06-18'
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name, arguments: args }
        })
      })
    );
    return JSON.stringify(await res.json());
  }
  try {
    const { localCatalog } = await import('../src/lib/server/ai/local-catalog.ts');
    for (const mode of ['sandbox', 'native', 'compact']) {
      turn.native = mode === 'native' ? ({ trusted: true } as typeof turn.native) : undefined;
      const catalog = await localCatalog(turn, mode === 'compact');
      const tools = catalog!.spec.tools;
      const { workerInstructions } = await import('#lib/server/ai/call.ts');
      for (const collaborate of [false, true]) {
        const prompt = workerInstructions(collaborate, false, false);
        turn.workflowPreview = {} as NonNullable<typeof turn.workflowPreview>;
        const previewTools = (await localCatalog(turn, mode === 'compact'))!.spec.tools;
        delete turn.workflowPreview;
        for (const name of workerInstructions(collaborate, true, false).match(
          /\b[a-z]+(?:_[a-z]+)+\b/g
        ) ?? [])
          assert.ok(
            previewTools.some((t) => t.name === name),
            mode + ' ' + name
          );
        assert.doesNotMatch(prompt, /ask_user|propose_stage_complete/);
        for (const name of ['report_handoff', 'report_blocker', 'escalate_to_user'])
          assert.ok(prompt.includes(name));
        for (const name of prompt.match(/\b[a-z]+(?:_[a-z]+)+\b/g) ?? [])
          assert.ok(
            tools.some((t) => t.name === name),
            mode + ' ' + name
          );
      }
      for (const name of ['report_handoff', 'report_blocker', 'escalate_to_user']) {
        assert.equal(tools.find((t) => t.name === name)?.deferLoading, false, mode + ' ' + name);
      }
      assert.ok(
        !tools.some((t) =>
          [
            'spawn_worker',
            'message_worker',
            'check_workers',
            'control_workers',
            'request_access_review'
          ].includes(t.name)
        )
      );
    }
    const { permitAsks, answerPermit } = await import('../src/lib/server/ai/permits.ts');
    const pending = invoke('report_blocker', {
      kind: 'decision',
      summary: 'Spacing',
      detail: 'Choose a distance',
      options: [
        { label: 'Three rows', description: 'Compact spacing' },
        { label: 'Five rows', description: 'More space' }
      ]
    });
    for (let i = 0; i < 100 && !permitAsks().some((a) => a.chat === child); i++)
      await new Promise((resolve) => setTimeout(resolve, 10));
    const card = permitAsks().find((a) => a.chat === child)!;
    assert.equal(card.questions?.[0].id, ids.taskId);
    assert.equal(card.questions?.[0].question, 'Spacing');
    assert.equal(card.questions?.[0].detail, 'Choose a distance');
    const { hudChat, hudCounts } = await import('../src/lib/chats/hud.ts');
    const row = hudChat(child, 'Worker', true, false, [], null, true)!;
    assert.equal(hudCounts([row], [card]).waiting, 1);
    const reply = () =>
      answerPermit(card.id, card.code, true, undefined, undefined, [['Three rows']]);
    assert.equal(reply(), true);
    assert.equal(reply(), false);
    assert.match(await pending, /Three rows/);
    assert.ok(!permitAsks().some((a) => a.id === card.id));
    assert.match(
      await invoke('report_handoff', { summary: 'Missing example', outcome: 'blocked' }),
      /exact question/
    );
    const guidance = 'Should I add a sample entry?';
    assert.match(
      await invoke('report_handoff', { summary: 'Missing example', outcome: 'blocked', guidance }),
      /Result received/
    );
    assert.equal(worker.report?.guidance, guidance);
    assert.deepEqual(worker.run.artifacts, {});
    const { withHistory } = await import('../src/lib/server/diagnostics.ts');
    const { openHistory } = await import('../src/lib/server/diagnostic-store.ts');
    const history = openHistory(join(root, 'handoff'));
    try {
      const delivered = await withHistory(history, () =>
        invoke('report_handoff', { summary: 'Done', outcome: 'completed' })
      );
      assert.match(delivered, /Result received/);
      const { result } = JSON.parse(delivered);
      assert.ok(!result.isError);
      assert.equal(result._meta['uuli/outcome'], 'changed');
      assert.ok(
        history
          .read(0)
          .some(
            (row) =>
              row.event === 'mcp.live' &&
              'ms' in row.data &&
              'tool' in row.data &&
              'reason' in row.data &&
              row.data.tool === 'report_handoff' &&
              row.data.reason === 'changed'
          )
      );
    } finally {
      history.close();
    }
    assert.equal(worker.report?.summary, 'Done');
    const { receipt } = await import('../src/lib/server/workflows/receipt.ts');
    const { collectReceipt } = await import('../src/lib/server/workflows/observed.ts');
    const report = {
      summary: 'Done',
      outcome: 'completed',
      checks: [
        { name: 'Type check', passed: true, detail: 'Clean' },
        { name: 'Lint', passed: true }
      ]
    };
    worker.checks = [];
    assert.match(await invoke('report_handoff', report), /Result received/);
    const native = receipt('Done', worker.report);
    await collectReceipt(child, null, native);
    assert.deepEqual(
      native.checks,
      report.checks.map((c) => ({ ...c, source: 'reported' }))
    );
    worker.checks = [{ name: ' TYPE   check ', passed: false }];
    assert.match(await invoke('report_handoff', report), /Result received/);
    const mixed = receipt('Done', worker.report);
    await collectReceipt(child, null, mixed);
    assert.deepEqual(mixed.checks, [
      { name: 'TYPE check', passed: false, source: 'observed' },
      { name: 'Lint', passed: true, source: 'reported' }
    ]);
    workers.delete(child);
    assert.doesNotMatch(
      await invoke('report_handoff', { summary: 'Too late', outcome: 'completed' }),
      /Result received/
    );
    assert.equal(worker.report?.summary, 'Done');
  } finally {
    closeTurn(turn);
    workers.delete(child);
    await mem.db.query('delete from workflow_runs where id=$1', [ids.runId]);
    await mem.db.query('delete from chats where id in ($1,$2)', [parent, child]);
  }
});
const overriddenBy = new Map<string, string>();
for (const [group, own] of groups)
  for (const [exit, build] of Object.entries(own)) {
    assert.ok(
      !overriddenBy.has(exit),
      `${exit} has a builder in ${overriddenBy.get(exit)} and ${group}`
    );
    overriddenBy.set(exit, group);
    builders[exit as Exit] = build as (typeof builders)[Exit];
  }

test('every ledger purpose, MCP tool and chat read tool has one exit policy and one row builder', () => {
  const purposes = [
    ...Object.keys(AI_PURPOSES),
    ...Object.keys(MCP_TOOLS).map((t) => `mcp:${t}`),
    ...Object.keys(LIVE_TOOLS).map((t) => `live:${t}`)
  ].sort();
  assert.ok(purposes.length > 0);
  assert.deepEqual(Object.keys(EXITS).sort(), purposes);
  assert.deepEqual(Object.keys(builders).sort(), purposes);
});

test("every exit's ledger row counts exactly what its gate held", async () => {
  // A rule of the user's own holds nothing: only the secrets check does.
  await sayRule('garden fence');
  const exits = Object.keys(EXITS) as Exit[];
  assert.ok(exits.length > 0);
  for (const exit of exits) {
    const { row, sent } = await builders[exit]([HELD, FINE]);
    assert.equal(row.purpose, exit);
    assert.match(sent, /garden fence/, `${exit} sent the line with no secret`);
    assert.match(sent, /2580/, exit);
    assert.deepEqual(row.withheld, [], exit);
  }
});

// A calendar event's place and who is invited stay on the Mac: the Calendar switch promises the
// user's AI event titles only. Two stored events hold a place. One is with a person the question
// names, so recall walks to it from them; the other has an invitee no one asked about, so their
// name can leave only from the event.
const PLACE = '14 Elm Street';
const INVITEE = 'Dana Whitfield';
const ASKED = 'Find the pottery class, and what is on with Ana Lind today?';

async function seedEvents(): Promise<() => Promise<void>> {
  const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
  await mem.db.query(
    `insert into nodes (id, type, label, facts) values ('gate-cal-ana', 'entity', 'Ana Lind', '{"kind":"person"}')`
  );
  await mem.db.query(
    `insert into moments (id, at, source, app, kind, title, detail, who, from_me, minutes) values
     ('gate-cal-club', $1, 'calendar', 'Calendar', 'event', 'Book club', $3, 'Ana Lind', true, 60),
     ('gate-cal-class', $2, 'calendar', 'Calendar', 'event', 'Pottery class', $3, $4, true, 90)`,
    [ago(1), ago(2), `Home, ${PLACE}`, INVITEE]
  );
  // A vector each, as the moments' vector processor gives them, so the find search sees them.
  const [vector] = await embed(['Pottery class']);
  await mem.db.query(`update moments set embedding = $1::vector where id like 'gate-cal-%'`, [
    JSON.stringify(vector)
  ]);
  return async () => {
    await mem.db.query(`delete from moments where id like 'gate-cal-%'`);
  };
}

const MCP_ARGS: Partial<Record<string, Record<string, unknown>>> = {
  search_thoughts: { query: ASKED },
  explore: { id: 'gate-cal-ana' },
  my_day: {},
  close_item: { id: 'gate-cal-none' },
  set_due: { id: 'gate-cal-none', when: 'none' },
  read_text: { id: 'passage:gate-cal-none' },
  update_thought: { id: 'gate-cal-none', content: 'The garden fence needs paint' },
  forget_thought: { id: 'gate-cal-none' },
  why_believe: { id: 'gate-cal-none' },
  capture_thought: { content: 'The garden fence needs paint' }
};

/**
 * What leaves by each exit whose own code reads stored moments, asked about the events. Every
 * other exit sends what its row builder gives it, with the events stored beside it.
 */
const readsMoments: Partial<Record<Exit, () => Promise<string>>> = {
  chat: async () => {
    const p = await chatPrompt({ question: ASKED });
    return `${p.system}\n${p.text}`;
  },
  panel: async () => {
    const { request } = await panelPrompt('ask', { app: 'Notes' }, ASKED, new Date());
    return `${request.system.text}\n${request.prompt.text}`;
  },
  make: async () => (await draft('post', ASKED)).sent,
  ...Object.fromEntries(
    Object.keys(MCP_TOOLS).map((t) => [`mcp:${t}`, () => call(t, MCP_ARGS[t] ?? {})])
  )
};

for (const exit of Object.keys(EXITS) as Exit[])
  test(`${exit} sends no calendar event's place or who is invited`, async () => {
    await mem.setSetting('access', access(true));
    const done = await seedEvents();
    try {
      const sent = await (readsMoments[exit]?.() ?? builders[exit]([FINE]).then((b) => b.sent));
      assert.ok(sent.trim() !== '', `${exit} sent something`);
      // On an exit that names people as labels, the invitee would leave as their label.
      const label = (await openGate(exit)).name(INVITEE);
      const said = [...new Set([PLACE, INVITEE, label])].filter((w) =>
        new RegExp(`\\b${w}\\b`).test(sent)
      );
      assert.deepEqual(said, [], `${exit} sent a place or who is invited`);
    } finally {
      await done();
    }
  });

// A timed plan that runs into a calendar event says so in its why line. The event's title goes
// with it only in the user's own chat; every other exit hears the time alone, even with the
// Calendar switch on. who_am_i and my_day carry calendar titles from their own reads, not from the
// list's why line, so the title rows above judge them.
const CLASH_TITLE = 'Harbour gala rehearsal';
const CLASH_NAMED: readonly Exit[] = ['chat'];
/** The other exits that send the list with its why lines, so each must say the clash by time. */
const CLASH_TIMED: readonly Exit[] = ['panel', 'make', 'mcp:search_thoughts', 'mcp:my_list'];
const CARRY_TITLES: readonly Exit[] = ['mcp:who_am_i', 'mcp:my_day'];

async function seedClash(): Promise<() => Promise<void>> {
  // Two days ahead at 10 AM: inside the order's calendar window whatever the hour, and never today.
  const now = new Date();
  const at = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 2, 10).toISOString();
  await mem.db.query(
    `insert into keepers (id, kind, title, app, due, found, confidence) values
     ('gate-clash-plan', 'plan', 'Pick up the lanterns', 'Messages', $1, now(), 'heard')`,
    [at]
  );
  // The user's own event, in the calendar ahead as the calendar's processor writes it.
  await nodesAsCalendar(
    [{ id: 'gate-clash-event', label: CLASH_TITLE, at, facts: { invited: false, minutes: 60 } }],
    now
  );
  return async () => {
    await mem.db.query(`delete from keepers where id = 'gate-clash-plan'`);
    await mem.db.query(`delete from calendar_ahead`);
  };
}

for (const exit of Object.keys(EXITS) as Exit[])
  test(`${exit} names a list item's clashing event only in the user's own chat`, async (t) => {
    if (CARRY_TITLES.includes(exit)) return t.skip('carries calendar titles from its own reads');
    await met();
    await mem.setSetting('access', access(true));
    const done = await seedClash();
    try {
      const sent = await (readsMoments[exit]?.() ?? builders[exit]([FINE]).then((b) => b.sent));
      assert.ok(sent.trim() !== '', `${exit} sent something`);
      if (CLASH_NAMED.includes(exit))
        assert.match(sent, /clashes with Harbour gala rehearsal at 10 AM/, `${exit} names it`);
      else {
        assert.ok(!sent.includes(CLASH_TITLE), `${exit} sent the clashing event's title`);
        if (CLASH_TIMED.includes(exit))
          assert.match(sent, /clashes with a calendar event at 10 AM/, `${exit} says the time`);
      }
    } finally {
      await done();
    }
  });

// Calendar titles leave by an MCP exit only as the Calendar switch and the exit's policy allow:
// with the switch on, who_am_i and my_day carry them, a title someone else wrote fenced as their
// words; with it off, and on every other MCP exit, no title leaves. Each row stores the events
// as the scan keeps them (calendar items, linked to a thing the question names) and as the day
// keeps them (moments, which my_day reads), then asks every way the exit's tool can reach them.
const OWN_TITLES = ['Kiln firing evening', 'Glaze mixing morning'];
const INVITE_TITLES = ['Quarterly harbour audit', 'Lighthouse budget review'];
const TITLES = [...OWN_TITLES, ...INVITE_TITLES];
const TITLE_IDS = TITLES.map((_, i) => `gate-ttl-${i}`);
const TITLED_DAY = '2026-11-21';
const FENCED = /<(their_words_[0-9a-f]{24})>[^<]*<\/\1>/g;

async function seedTitles(): Promise<() => Promise<void>> {
  const vectors = await embed(TITLES);
  const soon = new Date(Date.now() + 86_400_000).toISOString();
  const invited = (i: number) => i >= OWN_TITLES.length;
  await mem.upsertNodes([
    { id: 'gate-ttl-hub', type: 'entity', label: 'Harbour studio', facts: { kind: 'project' } },
    ...TITLES.map((label, i) => ({
      id: TITLE_IDS[i],
      type: 'item' as const,
      source: 'calendar' as const,
      kind: 'upcoming',
      label,
      text: `Coming up: "${label}" (social).`,
      bucket: 'creative' as const,
      weight: 50,
      at: soon,
      facts: { kind: 'social', allDay: false, invited: invited(i) },
      embedding: vectors[i]
    }))
  ]);
  await mem.upsertEdges(
    TITLE_IDS.map((id) => ({ from: 'gate-ttl-hub', to: id, kind: 'mentions', weight: 1 }))
  );
  // The calendar ahead holds the same occurrences, as the calendar's processor writes them.
  await calendarFromNodes(new Date());
  const at = new Date(2026, 10, 21, 10).toISOString();
  for (const [i, title] of TITLES.entries())
    await mem.db.query(
      `insert into moments (id, at, source, app, kind, title, from_me, minutes, embedding)
       values ($1, $2, 'calendar', 'Calendar', 'event', $3, $4, 60, $5::vector)`,
      [TITLE_IDS[i], at, title, !invited(i), JSON.stringify(vectors[i])]
    );
  return async () => {
    await mem.db.query(`delete from moments where id like 'gate-ttl-%'`);
    await mem.db.query(`delete from nodes where id like 'gate-ttl-%'`);
    await mem.db.query(`delete from calendar_ahead`);
  };
}

/** Every call of a tool that could reach the stored events; one plain call for the rest. */
const TITLED_CALLS: Partial<Record<string, Record<string, unknown>[]>> = {
  search_thoughts: [{ query: `${TITLES.join(', ')} at the Harbour studio`, about: TITLE_IDS }],
  explore: [{ id: 'gate-ttl-hub' }, ...TITLE_IDS.map((id) => ({ id }))],
  my_day: [{ day: TITLED_DAY }],
  close_item: [{ id: 'gate-ttl-none' }],
  set_due: [{ id: 'gate-ttl-none', when: 'none' }],
  read_text: [{ id: 'passage:gate-ttl-none' }],
  update_thought: [{ id: 'gate-ttl-none', content: 'The garden fence needs paint' }],
  forget_thought: [{ id: 'gate-ttl-none' }],
  why_believe: [{ id: 'gate-ttl-none' }],
  capture_thought: [{ content: 'The garden fence needs paint' }]
};

const MCP_EXITS = (Object.keys(EXITS) as Exit[]).filter((e) => e.startsWith('mcp:'));

test('only who_am_i and my_day may carry calendar titles', () => {
  assert.deepEqual(MCP_EXITS.filter((e) => EXITS[e].calendar).sort(), [
    'mcp:my_day',
    'mcp:who_am_i'
  ]);
});

test("a stored calendar title is a plain line only where its exit carries it, and an invite's only where other people's words go", async () => {
  const event = (invited: boolean) => ({
    source: 'calendar' as const,
    kind: 'upcoming',
    facts: { invited }
  });
  const nodes = [
    event(false),
    event(true),
    { source: 'files' as const, kind: 'file', facts: {} },
    // A kind of time on the calendar ("Exercise") names no event, so it goes like any node.
    { source: 'calendar' as const, kind: 'time-kind', facts: {} }
  ];
  const says = async (exit: Exit) => {
    const gate = await openGate(exit);
    return nodes.map((n) => maySayNode(n, gate));
  };
  for (const on of [false, true]) {
    await mem.setSetting('access', access(on));
    assert.deepEqual(await says('chat'), [true, true, true, true], `chat, switch ${on}`);
    assert.deepEqual(await says('mcp:who_am_i'), [on, false, true, true], `who_am_i, switch ${on}`);
    assert.deepEqual(
      await says('mcp:search_thoughts'),
      [false, false, true, true],
      `search_thoughts, switch ${on}`
    );
  }
});

for (const exit of MCP_EXITS)
  test(`${exit} carries calendar titles only with the Calendar switch on and its policy, an invite's fenced`, async () => {
    await met();
    const done = await seedTitles();
    try {
      for (const on of [false, true]) {
        await mem.setSetting('access', access(on));
        const tool = exit.slice('mcp:'.length);
        const sent: string[] = [];
        for (const args of TITLED_CALLS[tool] ?? [{}]) sent.push(await call(tool, args));
        const all = sent.join('\n');
        assert.ok(all.trim() !== '', `${exit} answered`);
        const unfenced = all.replace(FENCED, '');
        const where = `${exit} with the switch ${on ? 'on' : 'off'}`;
        if (on && EXITS[exit].calendar) {
          for (const t of OWN_TITLES) assert.ok(unfenced.includes(t), `${where} says "${t}"`);
          for (const t of INVITE_TITLES) {
            assert.match(
              all,
              new RegExp(`<(their_words_[0-9a-f]{24})>${t}</\\1>`),
              `${where} fences "${t}"`
            );
            assert.ok(!unfenced.includes(t), `${where} says "${t}" only fenced`);
          }
        } else {
          const said = TITLES.filter((t) => all.includes(t));
          assert.deepEqual(said, [], `${where} says no calendar title`);
        }
      }
    } finally {
      await done();
    }
  });

// The canary: no message words and no list title someone else wrote reach a sealed request outside
// a fence. Three markers are planted, one in a message Ana sent, one in lines the user forwarded
// (to Ana, and as the last line of a chat with Bea), one in a list title Ana asked. Every exit that
// carries recall's or the day's lines, or one list item, is asked, and each marker may stand only
// between fence tags, or nowhere. Nothing tells a forward from the user's own line: the store says
// the user sent it, so it is fenced and labelled as theirs, like every line found
// (docs/decisions/2026-12-09_everything-found-is-fenced-and-names-match-as-written.md).
// Each marker is lower case, so no namer reads it as a name; mostly digits, so the topic engine
// drops it as a number (`tokenize` in @uuli/topics) and it can never come back as a topic keyword;
// and no run of eight digits, so the number mask never covers it.
// Out of scope, by recorded decisions: calendar titles (a chat, the panel and Make still get them
// from recall: docs/decisions/2026-11-27_calendar-titles-with-the-calendar-switch.md); page titles,
// window titles and file names (they reach recall as node labels and topic examples, and a fence
// needs who wrote them stored on the data, tracked as NEW-2182); topic keywords (hard rule 2).
// Out of scope by what they read: the sorter, the reply check and the AI read fence a flagged
// line or an item themselves and read no recall or day lines; the reveal and the Mirror send the
// scan's summary, which holds no message text; the MCP exits ask recall and the find search with
// `withText: false`, so they carry no one else's message words at all.
const CANARY = { received: '7k3q9x1', forwarded: '4w8z2v6', asked: '5j1m8r3' };
const ANA = 'Ana Lind';
const ABOUT_ANA = "What's going on with Ana Lind today?";
const FIND_ANA = 'What did Ana Lind say about the ladder?';

async function seedCanary(): Promise<{ item: string; done: () => Promise<void> }> {
  // Minutes ago, so each line is in today's user day whenever the row runs past 4 AM.
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
  await mem.upsertNodes([
    {
      id: 'gate-canary-ana',
      type: 'entity',
      label: ANA,
      facts: { kind: 'person', aliases: [ANA], handles: [] }
    }
  ]);
  const lines = [
    // A forward: sent from the user's account, someone else's words. The greeting is no signal.
    [
      'fwd-ana',
      4,
      'gate-canary-ana',
      null,
      true,
      `You to ${ANA}`,
      `Good morning! Priya would it be possible to bring the ${CANARY.forwarded} key?`
    ],
    [
      'ana',
      2,
      'gate-canary-ana',
      ANA,
      false,
      ANA,
      `Can you bring the ${CANARY.received} ladder on Sunday?`
    ],
    [
      'fwd-bea',
      3,
      'gate-canary-bea',
      null,
      true,
      'You to Bea Lund',
      `Hi Priya, can you send the ${CANARY.forwarded} form?`
    ]
  ] as const;
  for (const [id, minutes, conversation, who, fromMe, title, detail] of lines)
    await mem.db.query(
      `insert into moments (id, at, source, app, kind, title, detail, who, conversation, from_me)
       values ($1, $2, 'messages', 'Messages', 'message', $3, $4, $5, $6, $7)`,
      [`gate-canary-${id}`, ago(minutes), title, detail, who, conversation, fromMe]
    );
  // A vector each, as the moments' vector processor gives them, so the find search sees them.
  const [vector] = await embed(['the ladder']);
  await mem.db.query(`update moments set embedding = $1::vector where id like 'gate-canary-%'`, [
    JSON.stringify(vector)
  ]);
  // The forward kept word for word as a passage, as the message scanner keeps it, so a chat's
  // search_memory finds it.
  await mem.upsertPassages([
    {
      id: 'gate-canary-fwd-ana:0',
      source: 'messages',
      kind: 'message',
      item: 'messages:gate-canary-ana',
      title: `Messages, with ${ANA}`,
      text: `Good morning! Priya would it be possible to bring the ${CANARY.forwarded} ladder key?`,
      who: null,
      from_me: true,
      conversation: 'gate-canary-ana',
      app: 'Messages',
      at: ago(4),
      embedding: vector
    }
  ]);
  await mem.db.query(
    `insert into keepers (id, kind, title, who, app, conversation, found, title_by)
     values ('gate-canary-ask', 'ask', $1, $2, 'Messages', 'gate-canary-ana', $3, 'them')`,
    [`Bring the ${CANARY.asked} ladder on Sunday`, ANA, ago(2)]
  );
  await mem.saveReveal('gate-canary-reveal', 'gate-canary-run', {
    headline: 'Someone who paints fences.',
    name: 'Priya',
    observations: [],
    questions: [],
    withheld: [],
    script: [],
    stats: { sources: 0, items: 0, ms: 0 },
    generatedBy: 'local',
    createdAt: new Date().toISOString()
  });
  forgetOwnerNames();
  return {
    item: 'gate-canary-ask',
    done: async () => {
      await mem.db.query(`delete from moments where id like 'gate-canary-%'`);
      await mem.db.query(`delete from passages where id like 'gate-canary-%'`);
      await mem.db.query(`delete from keepers where id like 'gate-canary-%'`);
      await mem.db.query(`delete from ready where item_id like 'gate-canary-%'`);
      await mem.db.query(`delete from reveals where id = 'gate-canary-reveal'`);
      forgetOwnerNames();
    }
  };
}

/** What a chat's search_memory answers its AI, through the local endpoint as a turn calls it. */
async function searchMemoryText(query: string): Promise<string> {
  const choice = { sources: {}, folders: [], agent: { cli: 'claude' as const }, liveReads: true };
  const turn = openTurn({ agent: choice.agent, access: choice, firstLine: 1, now: new Date() })!;
  try {
    const res = await handleLocalMcp(
      new Request('http://127.0.0.1/mcp/local', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          authorization: `Bearer ${turn.token}`,
          'mcp-protocol-version': '2025-06-18'
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'search_memory', arguments: { query } }
        })
      })
    );
    const body = (await res.json()) as { result?: { content: { text: string }[] } };
    assert.ok(body.result, 'search_memory answered');
    return body.result.content.map((c) => c.text).join('\n');
  } finally {
    closeTurn(turn);
  }
}

/** What the fake AI app was sent in its one run, system text included. */
function onlyRun(runs: { args: string[]; input: string }[], exit: string): string {
  assert.equal(runs.length, 1, `${exit} made one call`);
  return `${runs[0].args.join('\n')}\n${runs[0].input}`;
}

test("no exit sends someone else's message words or list title outside a fence", async () => {
  const { item, done } = await seedCanary();
  try {
    const panel = async (q: string) => {
      const { request } = await panelPrompt('ask', { app: 'Notes' }, q, new Date());
      return `${request.system.text}\n${request.prompt.text}`;
    };
    const chat = async (q: string) => {
      const p = await chatPrompt({ question: q });
      return `${p.system}\n${p.text}`;
    };
    const sent: Record<string, string> = {
      chat: await chat(ABOUT_ANA),
      // A chat finds with its search_memory tool, so what it sends is that tool's answer.
      'chat, search_memory': await searchMemoryText(FIND_ANA),
      panel: await panel(ABOUT_ANA),
      make: (await draft('post', ABOUT_ANA)).sent,
      change: await (async () => {
        const fake = install(() => ({
          value: {
            due: null,
            clearDue: false,
            title: null,
            commit: null,
            status: null,
            said: 'Noted.'
          }
        }));
        await editKeeper(item, 'move it to Friday', new Date());
        return onlyRun(fake.runs, 'change');
      })(),
      ready: await (async () => {
        const fake = install(() => ({ value: { text: 'Yes, Sunday is fine.', note: 'Short.' } }));
        await prepareReply(item, new Date());
        return onlyRun(fake.runs, 'ready');
      })()
    };
    const unfenced = Object.entries(sent).flatMap(([exit, text]) => {
      const outside = text.replace(FENCED, '');
      return Object.entries(CANARY)
        .filter(([, marker]) => outside.includes(marker))
        .map(([plant]) => `${exit}: ${plant}`);
    });
    assert.deepEqual(unfenced, [], 'markers sent outside a fence');
    // Each plant reaches a request, so a marker found nowhere is the rule holding, not a miss.
    const fenced = (text: string, marker: string) =>
      [...text.matchAll(FENCED)].some((m) => m[0].includes(marker));
    assert.ok(fenced(sent.chat, CANARY.received), 'a chat about Ana carries her message, fenced');
    assert.ok(fenced(sent.chat, CANARY.asked), "a chat about Ana carries her ask's title, fenced");
    assert.ok(
      fenced(sent['chat, search_memory'], CANARY.forwarded),
      'search_memory carries a forwarded line, fenced'
    );
  } finally {
    await done();
  }
});

// Registered last, after every import and test: with a name filter the runner can run a root
// `after` while this file still awaits an import, which removed the database under the tests.
after(() => {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(root, { recursive: true, force: true });
});
