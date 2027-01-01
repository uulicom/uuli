// The Usage page's rows, comparisons, limits and saved choices. Every profile here is invented.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TokenReport } from '#lib/server/ai/usage.ts';
import {
  age,
  countdown,
  keepExpired,
  limitRow,
  limitRows,
  limitsLede,
  nextExpiry,
  type LimitProfile
} from '#lib/usage/limits.ts';
import { latest } from '#lib/usage/latest.ts';
import {
  followPeriod,
  linkedTab,
  PERIOD_KEY,
  savedPeriod,
  savedTab,
  savePeriod,
  saveTab,
  TAB_KEY
} from '#lib/usage/preferences.ts';
import {
  ALL,
  breakdown,
  change,
  comparesRows,
  goneNote,
  listed,
  partial,
  rowChange,
  scale,
  sortRows,
  stacks,
  type Counts,
  type UsageReport,
  type UsageView
} from '#lib/usage/report.ts';

// The page reads a looser shape than the server sends. This line fails to compile if they part.
const accepts = (report: TokenReport): UsageReport => report;
void accepts;

const counts = (over: Partial<Counts> = {}): Counts => ({
  requests: 0,
  reported: 0,
  failedWithoutCount: 0,
  tokens: 0,
  input: 0,
  output: 0,
  inputReports: 0,
  outputReports: 0,
  unsplit: 0,
  ...over
});
const claude = counts({
  requests: 4,
  reported: 4,
  tokens: 900,
  input: 800,
  output: 100,
  inputReports: 4,
  outputReports: 4,
  cacheRead: 600,
  cacheReadReports: 4,
  cacheWrite: 0,
  cacheWriteReports: 4
});
const codex = counts({
  requests: 2,
  reported: 1,
  tokens: 100,
  input: 90,
  output: 10,
  inputReports: 1,
  outputReports: 1,
  cacheRead: 50,
  cacheReadReports: 1,
  cacheWrite: 0,
  cacheWriteReports: 0
});
const view = (name: string, totals: Counts, more: Partial<UsageView> = {}): UsageView => ({
  name,
  totals,
  buckets: [
    { at: 1, ...counts() },
    { at: 2, ...totals }
  ],
  largest: [],
  features: [{ name: 'Chats', ...totals }],
  ...more
});
const all = counts({
  requests: 6,
  reported: 5,
  tokens: 1000,
  input: 890,
  output: 110,
  inputReports: 5,
  outputReports: 5,
  cacheRead: 650,
  cacheReadReports: 5,
  cacheWrite: 0,
  cacheWriteReports: 4
});
const group = {
  name: 'Orchard',
  key: '["orchard"]',
  tokens: 300,
  rework: 60,
  requests: 2,
  reported: 2,
  input: 280,
  output: 20,
  cacheRead: 200,
  cacheReadReports: 2,
  cacheWrite: 0,
  cacheWriteReports: 0
};
const report = (more: Partial<UsageReport> = {}): UsageReport => ({
  period: '24h',
  until: 3,
  views: [
    view(ALL, all, {
      models: [
        { provider: 'Claude', model: 'sample-large', ...claude },
        { provider: 'Codex', model: null, ...codex }
      ]
    }),
    view('Claude', claude),
    view('Codex', codex),
    view('Grok Build', counts())
  ],
  workflowUsage: { 'By Workflow': [group], 'By Agent': [] },
  ...more
});

test('provider rows add up to the total, and a missing cache count is never shown as zero', () => {
  const r = report();
  const { rows } = breakdown(r, r.views[0], 'Providers');
  assert.deepEqual(
    rows.map((x) => x.name),
    ['Claude', 'Codex']
  );
  assert.equal(
    rows.reduce((n, x) => n + (x.tokens ?? 0), 0),
    all.tokens
  );
  assert.equal(rows[0].cacheWrite, 0);
  assert.equal(rows[1].cacheWrite, null);
});

test('a provider with requests and no counts has an unknown total', () => {
  const r = report();
  r.views[3] = view('Grok Build', counts({ requests: 2 }));
  const grok = breakdown(r, r.views[0], 'Providers').rows.at(-1)!;
  assert.deepEqual([grok.name, grok.tokens, grok.input], ['Grok Build', null, null]);
});

test('models keep their provider, and one with no name says so', () => {
  const r = report();
  const { rows } = breakdown(r, r.views[0], 'Models');
  assert.deepEqual(
    rows.map((x) => [x.name, x.provider]),
    [
      ['sample-large', 'Claude'],
      ['Model not recorded', 'Codex']
    ]
  );
  assert.match(breakdown(r, r.views[1], 'Models').why!, /no model breakdown/);
});

test('workflow rows carry rework and a remainder that makes them add up', () => {
  const r = report();
  const { rows } = breakdown(r, r.views[0], 'Workflows');
  assert.deepEqual(
    rows.map((x) => [x.name, x.tokens, x.requests]),
    [
      ['Orchard', 300, 2],
      ['Outside a workflow', 700, 4]
    ]
  );
  assert.equal(rows[0].rework, 60);
  assert.equal(rows[0].cacheWrite, null);
  assert.match(breakdown(r, r.views[0], 'Agents').why!, /No workflow ran/);
  assert.match(breakdown(r, r.views[1], 'Workflows').why!, /Choose All providers/);
});

const COUNTS = ['tokens', 'input', 'output', 'cacheRead', 'cacheWrite'] as const;
/** The remainder when one group sits beside these totals. */
function outside(totals: Counts, over: Partial<typeof group> = {}) {
  const r = report({
    views: [view(ALL, totals)],
    workflowUsage: { 'By Workflow': [{ ...group, ...over }], 'By Agent': [] }
  });
  const row = breakdown(r, r.views[0], 'Workflows').rows.at(-1)!;
  assert.ok(row.rest);
  return row;
}
// Everything the group reported, and nothing from anyone else.
const onlyGroup = counts({
  requests: 5,
  reported: 2,
  tokens: 300,
  input: 280,
  output: 20,
  inputReports: 2,
  outputReports: 2,
  cacheRead: 200,
  cacheReadReports: 2,
  cacheWrite: 0,
  cacheWriteReports: 0
});

test('requests outside a workflow that reported nothing are unknown, not zero', () => {
  const row = outside(onlyGroup);
  assert.deepEqual([row.requests, row.reported], [3, 0]);
  for (const k of COUNTS) assert.equal(row[k], null, k);
});

test('the remainder says how many of its requests were counted', () => {
  const row = outside(all);
  assert.deepEqual([row.requests, row.reported], [4, 3]);
  assert.deepEqual([row.tokens, row.input, row.output, row.cacheRead], [700, 610, 90, 450]);
});

test('a cache count reported only inside workflows is unknown outside them', () => {
  const totals = { ...all, cacheRead: 200, cacheReadReports: 2, cacheWrite: 40 };
  const row = outside(
    { ...totals, cacheWriteReports: 2 },
    { cacheWrite: 40, cacheWriteReports: 2 }
  );
  assert.deepEqual([row.tokens, row.cacheRead, row.cacheWrite], [700, null, null]);
});

test('a cache count only some requests reported is marked as partial, and a full one is not', () => {
  const r = report();
  const rows = breakdown(r, r.views[0], 'Providers').rows;
  const [full, none] = rows;
  assert.deepEqual([full.cacheWrite, partial(full, 'cacheWrite')], [0, false]);
  assert.deepEqual([none.cacheWrite, partial(none, 'cacheWrite')], [null, false]);
  // Four of five counted requests said how much they wrote, and two of three outside the workflow.
  const mixed = { ...all, cacheWrite: 40 };
  const some = breakdown(
    report({ views: [view(ALL, mixed), view('Claude', mixed)] }),
    view(ALL, mixed),
    'Providers'
  );
  assert.deepEqual([some.rows[0].cacheWrite, partial(some.rows[0], 'cacheWrite')], [40, true]);
  const row = outside({ ...mixed, cacheReadReports: 4 });
  assert.deepEqual([row.cacheRead, partial(row, 'cacheRead')], [450, true]);
  // A group that does not say how many requests reported leaves the coverage unknown, not partial.
  const old = outside({ ...mixed, cacheReadReports: 4 }, { cacheReadReports: undefined });
  assert.equal(old.reports?.cacheRead, undefined);
  assert.equal(partial(old, 'cacheRead'), false);
});

test('a zero reported outside a workflow stays a zero', () => {
  const row = outside({
    ...onlyGroup,
    reported: 3,
    inputReports: 3,
    outputReports: 3,
    cacheReadReports: 3,
    cacheWriteReports: 1
  });
  assert.equal(row.reported, 1);
  for (const k of COUNTS) assert.equal(row[k], 0, k);
});

test('input and output outside a workflow are unknown when only a total was reported', () => {
  const row = outside({ ...onlyGroup, reported: 3, tokens: 350, unsplit: 50 });
  assert.deepEqual([row.tokens, row.input, row.output], [50, null, null]);
});

test('a report without counts of reports never turns a missing remainder into zero', () => {
  const old = { reported: undefined, cacheReadReports: undefined, cacheWriteReports: undefined };
  const r = report({
    views: [view(ALL, onlyGroup)],
    workflowUsage: {
      'By Workflow': [{ ...group, ...old }],
      'By Agent': [{ ...group, ...old, tokens: 0, input: 0, output: 0, cacheRead: 0 }]
    }
  });
  const row = breakdown(r, r.views[0], 'Workflows').rows.at(-1)!;
  assert.equal(row.reported, undefined);
  for (const k of COUNTS) assert.equal(row[k], null, k);
  // The same holds for a listed row with nothing in it.
  assert.equal(breakdown(r, r.views[0], 'Agents').rows[0].tokens, null);
});

// Input and output are checked the same way, for both groupings. Each side is one or more requests.
type Side = { requests: number; reports: number; value: number };
const LENS_KEYS = { Workflows: 'By Workflow', Agents: 'By Agent' } as const;
function sides(field: 'input' | 'output', inside: Side, rest: Side, known = true) {
  const reports = `${field}Reports` as const;
  const requests = inside.requests + rest.requests;
  const value = inside.value + rest.value;
  const totals = counts({
    requests,
    reported: requests,
    tokens: 500,
    [field]: value,
    [reports]: inside.reports + rest.reports
  });
  const listed = {
    ...group,
    requests: inside.requests,
    reported: inside.requests,
    input: 0,
    output: 0,
    [field]: inside.value,
    ...(known && { [reports]: inside.reports })
  };
  return (['Workflows', 'Agents'] as const).map((lens) => {
    const r = report({
      views: [view(ALL, totals)],
      workflowUsage: { 'By Workflow': [], 'By Agent': [], [LENS_KEYS[lens]]: [listed] }
    });
    const { rows } = breakdown(r, r.views[0], lens);
    assert.deepEqual(
      rows.map((x) => !!x.rest),
      [false, true]
    );
    return rows.map((x) => [x[field], partial(x, field)]);
  });
}

for (const field of ['input', 'output'] as const) {
  const both = (rows: unknown[][]) => [rows, rows];

  test(`a zero ${field} outside a workflow shows when the workflow reported none`, () => {
    const missing = { requests: 1, reports: 0, value: 0 };
    const zero = { requests: 1, reports: 1, value: 0 };
    assert.deepEqual(
      sides(field, missing, zero),
      both([
        [null, false],
        [0, false]
      ])
    );
    // And the other way round.
    assert.deepEqual(
      sides(field, zero, missing),
      both([
        [0, false],
        [null, false]
      ])
    );
  });

  test(`an ${field} count only some requests reported is partial on both sides of a workflow`, () => {
    const some = { requests: 3, reports: 2, value: 40 };
    const full = { requests: 2, reports: 2, value: 30 };
    assert.deepEqual(
      sides(field, some, full),
      both([
        [40, true],
        [30, false]
      ])
    );
    assert.deepEqual(
      sides(field, full, some),
      both([
        [30, false],
        [40, true]
      ])
    );
    const zeros = { requests: 3, reports: 1, value: 0 };
    assert.deepEqual(
      sides(field, zeros, zeros),
      both([
        [0, true],
        [0, true]
      ])
    );
  });

  test(`a workflow that does not say how many reported ${field} keeps zeros unknown`, () => {
    const missing = { requests: 1, reports: 0, value: 0 };
    const zero = { requests: 1, reports: 1, value: 0 };
    for (const [inside, rest] of [
      [missing, zero],
      [zero, missing]
    ])
      assert.deepEqual(
        sides(field, inside, rest, false),
        both([
          [null, false],
          [null, false]
        ])
      );
    // More reports than the workflow has requests can only come from outside it.
    assert.deepEqual(
      sides(field, zero, { requests: 2, reports: 2, value: 0 }, false),
      both([
        [null, false],
        [0, false]
      ])
    );
    // A count above zero still shows, with its coverage unknown.
    assert.deepEqual(
      sides(
        field,
        { requests: 3, reports: 2, value: 40 },
        { requests: 3, reports: 1, value: 30 },
        false
      ),
      both([
        [40, false],
        [30, false]
      ])
    );
  });
}

test('sorting keeps missing counts and the remainder last in both directions', () => {
  const r = report();
  const { rows } = breakdown(r, r.views[0], 'Providers');
  for (const down of [true, false])
    assert.deepEqual(
      sortRows(rows, 'cacheWrite', down).map((x) => x.name),
      ['Claude', 'Codex']
    );
  assert.deepEqual(
    sortRows(rows, 'tokens', false).map((x) => x.name),
    ['Codex', 'Claude']
  );
  const flows = breakdown(r, r.views[0], 'Workflows').rows;
  for (const down of [true, false]) assert.ok(sortRows(flows, 'tokens', down).at(-1)?.rest);
});

test('the change names the earlier period, and claims nothing it cannot know', () => {
  const r = report();
  const at = (tokens: number, reported = 1, complete = true) =>
    change(
      { ...r, comparison: { from: 0, until: 1, complete } },
      {
        ...r.views[0],
        totals: { ...all, reported: all.requests },
        previous: { tokens, requests: 1, reported }
      }
    )?.text;
  assert.equal(at(800), 'Up 25% from the previous 24 hours');
  assert.equal(at(2000), 'Down 50% from the previous 24 hours');
  assert.equal(at(1000), 'Same as the previous 24 hours');
  assert.equal(at(0), 'Up from 0 in the previous 24 hours');
  assert.equal(at(0, 0), 'No counts from the previous 24 hours');
  assert.match(at(800, 1, false)!, /Not enough history/);
  assert.equal(change(r, r.views[0]), undefined);
});

test('a zero baseline is a zero, and requests without counts are not', () => {
  const r = report({ comparison: { from: 0, until: 1, complete: true } });
  const at = (now: Partial<Counts>, previous: [number, number, number]) => {
    const [tokens, requests, reported] = previous;
    const c = change(r, view(ALL, counts(now), { previous: { tokens, requests, reported } }));
    return c && [c.text.replace(' the previous 24 hours', ''), c.short];
  };
  const full = { requests: 2, reported: 2, tokens: 50 };
  assert.deepEqual(at(full, [0, 0, 0]), ['Up from 0 in', 'New']);
  assert.deepEqual(at(full, [0, 3, 3]), ['Up from 0 in', 'From 0']);
  assert.deepEqual(at(full, [0, 3, 0]), ['No counts from', '–']);
  assert.deepEqual(at({ ...full, tokens: 0 }, [0, 3, 3]), ['Same as', '0%']);
  // Nothing used now is a real drop. Nothing in either period has nothing to say.
  assert.deepEqual(at({}, [80, 3, 2]), ['Down 100% from', '−100%']);
  assert.equal(at({}, [0, 0, 0]), undefined);
  // Nothing counted now is unknown, so it is never a drop.
  assert.equal(at({ requests: 2 }, [80, 3, 3]), undefined);
});

test('a change between partial counts never claims more than was counted', () => {
  const r = report({ comparison: { from: 0, until: 1, complete: true } });
  const at = (tokens: number, missing: number, before: number, missingBefore: number) => {
    const c = change(
      r,
      view(ALL, counts({ requests: 4 + missing, reported: 4, tokens }), {
        previous: { tokens: before, requests: 4 + missingBefore, reported: 4 }
      })
    )!;
    return [c.text.replace(' the previous 24 hours', ''), c.short];
  };
  // What is missing can only widen these.
  assert.deepEqual(at(150, 1, 100, 0), ['Up at least 50% from', '~+50%']);
  assert.deepEqual(at(50, 0, 100, 1), ['Down at least 50% from', '~−50%']);
  assert.deepEqual(at(1496, 1, 1000, 0), ['Up at least 49% from', '~+50%']);
  // What is missing could undo these.
  assert.deepEqual(at(150, 0, 100, 1), ['Counted tokens up 50% from', '~+50%']);
  assert.deepEqual(at(50, 1, 100, 0), ['Counted tokens down 50% from', '~−50%']);
  assert.deepEqual(at(150, 1, 100, 1), ['Counted tokens up 50% from', '~+50%']);
  assert.deepEqual(at(100, 1, 100, 0), ['Counted tokens same as', '~0%']);
  assert.deepEqual(at(1001, 1, 1000, 0), ['Counted tokens up <1% from', '~+<1%']);
});

test('each row compares with itself, and only when the earlier period is whole', () => {
  const previous = { tokens: 600, requests: 4, reported: 4 };
  const models = [
    { provider: 'Claude', model: 'sample-large', ...claude, previous },
    { provider: 'Codex', model: null, ...codex, previous: { tokens: 0, requests: 0, reported: 0 } }
  ];
  const whole = { from: 0, until: 1, complete: true };
  const views = [view(ALL, all, { models }), view('Claude', claude, { previous })];
  const r = report({ comparison: whole, views });
  const { rows } = breakdown(r, r.views[0], 'Models');
  assert.ok(comparesRows(r, rows));
  assert.deepEqual(
    rows.map((row) => rowChange(r, row).short),
    ['+50%', 'New']
  );
  assert.ok(!comparesRows({ ...r, comparison: { ...whole, complete: false } }, rows));
  // Workflows carry no earlier counts, so they get no column of dashes.
  assert.ok(!comparesRows(r, breakdown(r, r.views[0], 'Workflows').rows));
  const unknown = { ...rows[0], reported: 0, tokens: null };
  assert.equal(rowChange(r, unknown).short, '–');
});

test('a model claims no change that requests with no model could undo', () => {
  const was = (tokens: number, requests = tokens ? 2 : 0) => ({
    tokens,
    requests,
    reported: requests
  });
  const used = (tokens: number) => counts(was(tokens));
  // One named model, and the same AI's requests with no model: [now, before] for each.
  const at = (named: [number, number], unnamed: [number, number], other = 'Codex') => {
    const models = [
      { provider: 'Codex', model: 'named', ...used(named[0]), previous: was(named[1]) },
      { provider: other, model: null, ...used(unnamed[0]), previous: was(unnamed[1]) }
    ];
    const r = report({
      comparison: { from: 0, until: 1, complete: true },
      views: [view(ALL, all, { models })]
    });
    const row = breakdown(r, r.views[0], 'Models').rows[0];
    const { text, short } = rowChange(r, row);
    return { r, row, short, text: text.replace(' the previous 24 hours', '') };
  };
  const unknown = 'Some requests have no model recorded, so it can’t compare with';
  // Earlier use may sit under no model, so the model is not known to be new.
  const fresh = at([500, 0], [0, 400]);
  assert.deepEqual([fresh.short, fresh.text], ['–', unknown]);
  // Use now may sit there, so it is not known to have stopped, and its zeros are not zeros.
  const gone = at([0, 500], [400, 0]);
  assert.deepEqual([gone.short, gone.text], ['–', unknown]);
  assert.equal(goneNote(gone.row), 'Not known now · 500 tokens before');
  for (const k of COUNTS) assert.equal(gone.row[k], null, k);
  // Sizes: none where the unnamed requests could undo the change, or make one.
  for (const [named, unnamed] of [
    [
      [150, 100],
      [0, 400]
    ],
    [
      [50, 100],
      [400, 0]
    ],
    [
      [150, 100],
      [10, 10]
    ],
    [
      [50, 100],
      [10, 10]
    ],
    [
      [100, 100],
      [10, 0]
    ],
    [
      [100, 100],
      [0, 10]
    ]
  ] as [[number, number], [number, number]][])
    assert.equal(at(named, unnamed).short, '–', JSON.stringify([named, unnamed]));
  // They can only widen these.
  assert.equal(at([150, 100], [10, 0]).text, 'Up at least 50% from');
  assert.equal(at([50, 100], [0, 10]).text, 'Down at least 50% from');
  assert.equal(at([500, 0], [400, 0]).short, 'New');
  const ended = at([0, 500], [0, 400]);
  assert.deepEqual(
    [ended.short, goneNote(ended.row), ended.row.tokens],
    ['−100%', 'No requests now · 500 tokens before', 0]
  );
  // The row with no model is not new, or gone, when only the recording of names changed.
  const rest = (named: [number, number], unnamed: [number, number]) => {
    const { r } = at(named, unnamed);
    const row = breakdown(r, r.views[0], 'Models').rows[1];
    return [rowChange(r, row).short, row.tokens, goneNote(row)];
  };
  assert.deepEqual(rest([0, 500], [400, 0]), ['–', 400, undefined]);
  // It is known to have no requests now.
  assert.deepEqual(rest([500, 0], [0, 400]), ['–', 0, 'No requests now · 400 tokens before']);
  // Another AI's requests say nothing about this one.
  assert.equal(at([500, 0], [0, 400], 'Claude').short, 'New');
  assert.equal(at([0, 500], [400, 0], 'Claude').short, '−100%');
  assert.equal(at([150, 100], [10, 10], 'Claude').text, 'Up 50% from');
});

test('what was used only in the earlier period is listed as a drop, and both periods add up', () => {
  const whole = { from: 0, until: 1, complete: true };
  const was = (tokens: number, requests: number, reported = requests) => ({
    tokens,
    requests,
    reported
  });
  const grok = was(80, 3, 2);
  const silent = was(0, 1, 0);
  const before = was(680, 8, 6);
  const gone = [
    { provider: 'Grok Build', model: 'old', ...counts(), previous: grok },
    { provider: 'Ollama', model: 'quiet', ...counts(), previous: silent }
  ];
  const models = [
    { provider: 'Claude', model: 'sample-large', ...claude, previous: was(600, 4) },
    { provider: 'Codex', model: null, ...codex, previous: was(0, 0) },
    ...gone
  ];
  const views = [
    view(ALL, all, {
      previous: before,
      models,
      features: models.map((m) => ({ ...m, name: 'For ' + m.provider }))
    }),
    view('Claude', claude, { previous: was(600, 4) }),
    view('Codex', codex, { previous: was(0, 0) }),
    view('Grok Build', counts(), { previous: grok }),
    view('Ollama', counts(), { previous: silent }),
    view('LM Studio', counts(), { previous: was(0, 0) })
  ];
  const r = report({ comparison: whole, views });
  for (const lens of ['Providers', 'Models', 'Features'] as const) {
    const { rows } = breakdown(r, r.views[0], lens);
    assert.equal(rows.length, 4, lens);
    for (const key of ['tokens', 'requests', 'reported'] as const) {
      const sum = (read: (row: (typeof rows)[number]) => number) =>
        rows.reduce((n, row) => n + read(row), 0);
      assert.equal(
        sum((row) => row[key] ?? 0),
        all[key]
      );
      assert.equal(
        sum((row) => row.before![key]),
        before[key]
      );
    }
    const [, , dropped, unknown] = rows;
    // No requests now is a zero in every count, never a missing one.
    for (const k of COUNTS) assert.deepEqual([dropped[k], partial(dropped, k)], [0, false], k);
    assert.equal(rowChange(r, dropped).short, '−100%');
    assert.equal(goneNote(dropped), 'No requests now · 80 tokens before, 2 of 3 counted');
    // Nothing was counted before either, so the drop has no size.
    assert.deepEqual(
      [unknown.tokens, rowChange(r, unknown).text, goneNote(unknown)],
      [
        0,
        'No counts from the previous 24 hours',
        'No requests now · 1 request before, none counted'
      ]
    );
    assert.equal(goneNote(rows[0]), undefined);
    // An earlier period that is not whole claims no drop.
    const short = { ...r, comparison: { ...whole, complete: false } };
    assert.equal(breakdown(short, r.views[0], lens).rows.length, 2, lens);
  }
  // Requests now without counts stay unknown beside a provider that made none.
  const now = report({
    comparison: whole,
    views: [views[0], view('Codex', counts({ requests: 2 }), { previous: was(50, 1) }), views[3]]
  });
  const [unknown, none] = breakdown(now, now.views[0], 'Providers').rows;
  assert.deepEqual(
    [unknown.tokens, rowChange(now, unknown).short, goneNote(unknown)],
    [null, '–', undefined]
  );
  assert.equal(none.tokens, 0);
  // A provider opened on its own still shows its drop when it has nothing now.
  assert.equal(breakdown(r, r.views[3], 'Providers').rows.length, 1);
  assert.ok(listed(r, r.views[3].totals, r.views[3].previous));
  assert.ok(!listed(r, r.views[5].totals, r.views[5].previous));
});

test('each chart column stacks to its total, with one provider order', () => {
  const r = report();
  const { providers, buckets } = stacks(r, r.views[0]);
  assert.deepEqual(providers, ['Claude', 'Codex']);
  for (const b of buckets)
    assert.equal(
      b.parts.reduce((n, p) => n + p.tokens, 0),
      b.tokens
    );
  assert.deepEqual(stacks(r, r.views[2]).providers, ['Codex']);
  for (const max of [0, 1, 7, 999, 1_234_567]) assert.ok(scale(max) >= max && scale(max) % 4 === 0);
});

const now = 1_800_000_000_000;
const minute = 60_000;
const reading = (left: number, expires = now + 10 * minute) => ({
  left,
  asOf: now - 5 * minute,
  resetsAt: now + 90 * minute,
  expires
});
const plan = (id: string, over: Partial<LimitProfile> = {}): LimitProfile => ({
  id,
  cli: 'claude',
  label: id,
  usage: { week: reading(80), fiveHours: reading(40), asOf: now - 5 * minute },
  ...over
});

test('limits stack both windows, and Codex shows its weekly one only', () => {
  const row = limitRow(plan('Garden'), now);
  assert.deepEqual(
    row.lines.map((l) => [l.label, l.left]),
    [
      ['5-hour', 40],
      ['Weekly', 80]
    ]
  );
  assert.equal(row.room, 40);
  const only = limitRow(plan('Orchard', { cli: 'codex' }), now);
  assert.deepEqual(
    only.lines.map((l) => l.label),
    ['Weekly']
  );
  assert.equal(only.room, 80);
});

test('an expired window shows no number, and only fully current profiles rank by room', () => {
  const half = plan('Half', {
    usage: { week: reading(90), fiveHours: reading(99, now), asOf: now }
  });
  assert.deepEqual(
    limitRow(half, now).lines.map((l) => l.left),
    [null, 90]
  );
  const rows = limitRows(
    {
      plans: [
        plan('None', { usage: null }),
        plan('Old', { usage: { week: reading(100, now - 1), asOf: now } }),
        plan('Garden'),
        half
      ]
    },
    now
  );
  assert.deepEqual(
    rows.map((r) => [r.label, r.state, r.room]),
    [
      ['Garden', 'reported', 40],
      ['Half', 'reported', 90],
      ['Old', 'expired', null],
      ['None', 'unavailable', null]
    ]
  );
  assert.deepEqual(
    rows.map((r) => r.sure),
    [true, false, false, false]
  );
  assert.equal(nextExpiry({ plans: [half] }, now), now + 10 * minute);
  assert.equal(nextExpiry({ plans: [half] }, now + 11 * minute), undefined);
});

test('a limited profile comes last, is marked, and is never the one with most room', () => {
  const codex = plan('Orchard', { cli: 'codex', limited: true });
  const rows = limitRows({ plans: [codex, plan('None', { usage: null }), plan('Garden')] }, now);
  assert.deepEqual(
    rows.map((r) => [r.label, r.limited, r.room]),
    [
      ['Garden', false, 40],
      ['None', false, null],
      ['Orchard', true, 80]
    ]
  );
  assert.match(limitsLede(rows), /\(Garden\) has the most room now, with 40% left/);
  assert.equal(limitsLede(rows.slice(1)), 'No AI plan is sure to have room now.');
  assert.equal(limitsLede(rows.slice(2)), 'Every AI plan is at a limit now.');
  assert.equal(limitsLede([]), 'No AI plan is sure to have room now.');
  // A server that does not send the flag says nothing about it.
  assert.equal(limitRow(plan('Garden'), now).limited, false);
  // The flag is the newest one, even beside a reading kept as expired.
  const kept = keepExpired(
    { plans: [codex] },
    { plans: [plan('Orchard', { usage: null })] },
    now + 11 * minute
  );
  assert.equal(limitRow(kept.plans[0], now + 11 * minute).limited, false);
});

test('a reading the server dropped stays as expired, but never one that vanished early', () => {
  const before = { plans: [plan('Garden')] };
  const gone = { plans: [plan('Garden', { usage: null })] };
  const late = now + 11 * minute;
  assert.equal(limitRow(keepExpired(before, gone, late).plans[0], late).state, 'expired');
  assert.equal(limitRow(keepExpired(before, gone, now).plans[0], now).state, 'unavailable');
  assert.equal(keepExpired(undefined, gone, now).plans[0].usage, null);
  const fresh = { plans: [plan('Garden', { usage: { week: reading(70, late + 1), asOf: late } })] };
  assert.deepEqual(
    limitRow(keepExpired(before, fresh, late).plans[0], late).lines.map((l) => l.left),
    [null, 70]
  );
});

test('countdowns and ages read in the largest useful units', () => {
  assert.deepEqual(
    [20_000, 45 * minute, 60 * minute, 134 * minute, 3 * 1440 * minute, 3000 * minute].map(
      countdown
    ),
    ['in 1m', 'in 45m', 'in 1h', 'in 2h 14m', 'in 3d', 'in 2d 2h']
  );
  assert.deepEqual([0, 5 * minute, 61 * minute, 1441 * minute].map(age), [
    'just now',
    '5 min ago',
    '1h ago',
    '1d ago'
  ]);
});

test('an open page follows the shared period, and its tab stays its own', () => {
  const held = new Map<string, string>();
  const was = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    value: {
      getItem: (k: string) => held.get(k) ?? null,
      setItem: (k: string, v: string) => held.set(k, v)
    },
    configurable: true
  });
  const here = new EventTarget();
  const tell = (key: string | null) =>
    here.dispatchEvent(Object.assign(new Event('storage'), { key }));
  const seen: string[] = [];
  try {
    saveTab('limits');
    const stop = followPeriod((p) => seen.push(p), here);
    held.set(PERIOD_KEY, '30d');
    tell(PERIOD_KEY);
    assert.deepEqual([seen, savedTab()], [['30d'], 'limits']);
    // The popover's tab, the page's tab and anything else in storage are not the period.
    for (const key of ['uuli.usage.popup-tab', TAB_KEY, 'theme']) tell(key);
    assert.deepEqual(seen, ['30d']);
    held.set(PERIOD_KEY, '12y');
    tell(PERIOD_KEY);
    held.clear();
    tell(null);
    assert.deepEqual(seen, ['30d', '24h', '24h']);
    stop();
    tell(PERIOD_KEY);
    assert.equal(seen.length, 3);
  } finally {
    if (was) Object.defineProperty(globalThis, 'localStorage', was);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  }
});

test('only the newest request is used, whatever order the answers come in', async () => {
  const request = latest();
  const log: string[] = [];
  // These ignore the abort, as an answer already on its way does.
  const start = (name: string) => {
    const answer = Promise.withResolvers<string>();
    let signal!: AbortSignal;
    const ended = request.run(
      (s) => ((signal = s), answer.promise),
      (got) => log.push(got),
      () => log.push(name + ' failed')
    );
    return { ...answer, ended, signal };
  };
  const day = start('24h');
  const week = start('7d');
  const month = start('30d');
  assert.deepEqual(
    [day, week, month].map((r) => r.signal.aborted),
    [true, true, false]
  );
  month.resolve('30d');
  await month.ended;
  day.resolve('24h');
  week.reject(new Error('late'));
  await Promise.all([day.ended, week.ended]);
  assert.deepEqual(log, ['30d']);

  const broken = start('7d');
  broken.reject(new Error('offline'));
  await broken.ended;
  const left = start('24h');
  request.stop();
  left.resolve('24h');
  await left.ended;
  assert.deepEqual(log, ['30d', '7d failed']);
});

test('the period and the tab are saved apart, with safe defaults', () => {
  const held = new Map<string, string>();
  const was = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const storage = (value: unknown) =>
    Object.defineProperty(globalThis, 'localStorage', { value, configurable: true });
  try {
    storage({
      getItem: (k: string) => held.get(k) ?? null,
      setItem: (k: string, v: string) => held.set(k, v)
    });
    assert.deepEqual([savedPeriod(), savedTab()], ['24h', 'tokens']);
    savePeriod('30d');
    saveTab('limits');
    assert.equal(PERIOD_KEY, 'uuli.usage.period');
    assert.deepEqual([savedPeriod(), savedTab()], ['30d', 'limits']);
    held.set(PERIOD_KEY, '12y').set(TAB_KEY, 'remaining');
    assert.deepEqual([savedPeriod(), savedTab()], ['24h', 'tokens']);
    const blocked = () => {
      throw new Error('blocked');
    };
    storage({ getItem: blocked, setItem: blocked });
    savePeriod('7d');
    assert.equal(savedPeriod(), '24h');
  } finally {
    if (was) Object.defineProperty(globalThis, 'localStorage', was);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  }
  assert.deepEqual(['limits', 'tokens', 'else', null].map(linkedTab), [
    'limits',
    'tokens',
    undefined,
    undefined
  ]);
});
