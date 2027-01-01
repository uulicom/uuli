import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { AI_NAME } from '#lib/chats/progress.ts';
import { acpMark } from '#lib/chats/provider-marks.ts';
import { PLACES } from '#lib/shell/places.ts';
import {
  countdown,
  keepExpired,
  limitRows,
  nextExpiry,
  partial,
  PERIOD_KEY,
  savedPeriod,
  savedTab,
  savePreference,
  TAB_KEY,
  tokenRows,
  type ProviderLimits,
  type UsageCounts
} from '#lib/usage/glance.ts';

const now = Date.UTC(2027, 0, 1);
const MINUTE = 60_000;
const DAY = 1440 * MINUTE;
const window = (left: number, resetsAt?: number) => ({
  left,
  asOf: now,
  resetsAt,
  expires: now + 15 * MINUTE
});
const plan = (
  cli: ProviderLimits['cli'],
  provider: string,
  usage: Omit<NonNullable<ProviderLimits['usage']>, 'asOf'> | null,
  label = provider
): ProviderLimits => ({
  id: cli + label,
  cli,
  provider,
  label,
  usage: usage && { ...usage, asOf: now }
});
const counts = (over: Partial<UsageCounts> = {}): UsageCounts => ({
  requests: 1,
  reported: 1,
  tokens: 0,
  input: 0,
  output: 0,
  inputReports: 1,
  outputReports: 1,
  ...over
});

function store(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value)
  };
}

test('the popup starts on Remaining and 24h, and each choice survives a restart on its own', () => {
  const disk = store();
  assert.equal(savedTab(disk), 'limits');
  assert.equal(savedPeriod(disk), '24h');
  savePreference(TAB_KEY, 'tokens', disk);
  assert.equal(savedTab(disk), 'tokens');
  assert.equal(savedPeriod(disk), '24h');
  savePreference(PERIOD_KEY, '30d', disk);
  assert.equal(savedPeriod(disk), '30d');
  // The Usage page reads the same key.
  assert.equal(disk.getItem('uuli.usage.period'), '30d');
});

test('an unknown saved value or blocked storage falls back to the defaults', () => {
  assert.equal(savedPeriod(store({ [PERIOD_KEY]: '90d' })), '24h');
  assert.equal(savedTab(store({ [TAB_KEY]: 'models' })), 'limits');
  const blocked = {
    getItem: () => {
      throw new Error('blocked');
    },
    setItem: () => {
      throw new Error('blocked');
    }
  };
  assert.equal(savedPeriod(blocked), '24h');
  assert.equal(savedTab(blocked), 'limits');
  savePreference(PERIOD_KEY, '7d', blocked);
});

test('the AI with the most room comes first, judged by its tightest window', () => {
  const { rows } = limitRows(
    [
      plan('claude', 'Claude', { fiveHours: window(5), week: window(95) }),
      plan('grok', 'Grok Build', { week: window(40) }),
      plan('codex', 'Codex', { week: window(70) })
    ],
    now
  );
  assert.deepEqual(
    rows.map((r) => r.name),
    ['Codex', 'Grok Build', 'Claude']
  );
});

test('only reported windows show, Codex is weekly only, and zero left is not unknown', () => {
  const { rows } = limitRows(
    [
      plan('codex', 'Codex', { fiveHours: window(3), week: window(70) }),
      plan('claude', 'Claude', { fiveHours: window(0) }),
      plan('agy', 'Antigravity', null),
      plan('grok', 'Grok Build', {})
    ],
    now
  );
  assert.deepEqual(
    rows.map((r) => [r.name, r.windows.map((w) => [w.label, w.left])]),
    [
      ['Codex', [['Weekly', 70]]],
      ['Claude', [['5h', 0]]]
    ]
  );
});

test('an expired window is said to be expired, and an AI with nothing current waits', () => {
  const limits = [
    plan('claude', 'Claude', { fiveHours: window(20, now + MINUTE), week: window(60, now + DAY) }),
    plan('grok', 'Grok Build', null)
  ];
  const left = (at: number) => limitRows(limits, at).rows[0]?.windows.map((w) => w.left);
  assert.deepEqual(left(now), [20, 60]);
  assert.deepEqual(left(now + MINUTE), [null, 60]);
  const later = limitRows(limits, now + 15 * MINUTE);
  assert.deepEqual(later.rows, []);
  // Grok Build never reported, so it is not waiting for a new reading either.
  assert.deepEqual(
    later.waiting.map((r) => r.name),
    ['Claude']
  );
});

test('an AI with an expired window comes after those fully known', () => {
  const { rows } = limitRows(
    [
      plan('claude', 'Claude', { fiveHours: { ...window(5), expires: now }, week: window(95) }),
      plan('codex', 'Codex', { week: window(30) })
    ],
    now
  );
  assert.deepEqual(
    rows.map((r) => r.name),
    ['Codex', 'Claude']
  );
});

test('a limited AI comes last and is marked, even when the windows shown have room', () => {
  // Codex is out of its 5h window, which is never shown.
  const codex = plan('codex', 'Codex', { week: window(90) });
  const claude = plan('claude', 'Claude', { week: window(10) });
  const order = (limits: ProviderLimits[]) =>
    limitRows(limits, now).rows.map((r) => [r.name, r.limited, r.room]);
  assert.deepEqual(order([{ ...codex, limited: true }, claude]), [
    ['Claude', false, 10],
    ['Codex', true, 90]
  ]);
  // The server leaves the field out once the limit is over.
  assert.deepEqual(order([codex, claude]), [
    ['Codex', false, 90],
    ['Claude', false, 10]
  ]);
  const partly = plan('grok', 'Grok Build', {
    fiveHours: { ...window(5), expires: now },
    week: window(50)
  });
  assert.deepEqual(
    order([{ ...codex, limited: true }, partly, claude]).map(([name]) => name),
    ['Claude', 'Grok Build', 'Codex']
  );
});

test('a limited AI stays listed when its readings expire or it never gave one', () => {
  const after = now + 15 * MINUTE;
  const limits = [
    { ...plan('agy', 'Antigravity', null), limited: true },
    { ...plan('codex', 'Codex', { week: window(90) }), limited: true },
    plan('claude', 'Claude', { week: window(60) }),
    plan('grok', 'Grok Build', { week: { ...window(20), expires: after + MINUTE } })
  ];
  const { rows, waiting } = limitRows(limits, after);
  assert.deepEqual(
    rows.map((r) => [r.name, r.limited, r.room]),
    [
      ['Grok Build', false, 20],
      // Expired readings before none, as on the Usage page, whatever the names.
      ['Codex', true, null],
      ['Antigravity', true, null]
    ]
  );
  assert.deepEqual(
    waiting.map((r) => r.name),
    ['Claude']
  );
});

test('a limited AI without a reading is listed with no windows, and an unlimited one is hidden', () => {
  const limited = [
    { ...plan('claude', 'Claude', null), limited: true },
    // Codex's 5h window is never shown, even when it is the only one and is used up.
    { ...plan('codex', 'Codex', { fiveHours: window(0, now + MINUTE) }), limited: true }
  ];
  const { rows, waiting } = limitRows(
    [
      ...limited,
      plan('grok', 'Grok Build', null),
      { ...plan('agy', 'Antigravity', null), limited: false }
    ],
    now
  );
  assert.deepEqual(
    rows.map((r) => [r.name, r.limited, r.room, r.windows]),
    [
      ['Claude', true, null, []],
      ['Codex', true, null, []]
    ]
  );
  assert.deepEqual(waiting, []);
  // Once the limit is over there is nothing left to show.
  const over = limited.map((l) => ({ ...l, limited: undefined }));
  assert.deepEqual(limitRows(over, now), { rows: [], waiting: [] });

  const popup = readFileSync(
    new URL('../src/lib/usage/UsagePopup.svelte', import.meta.url),
    'utf8'
  );
  // Words stand in for the bars. Nothing is drawn or counted down for a reading nobody gave.
  assert.match(popup, /\{#if !row\.windows\.length\}\s*<li[^>]*>No reading to show\.<\/li>/);
});

test('the newest answer decides who is limited, not a kept reading', () => {
  const before = [{ ...plan('codex', 'Codex', { week: window(90) }), limited: true }];
  const after = now + 15 * MINUTE;
  const [kept] = keepExpired(before, [plan('codex', 'Codex', null)], after);
  assert.equal(kept.usage?.week?.left, 90);
  assert.equal(kept.limited, undefined);
  const [still] = keepExpired(
    [plan('codex', 'Codex', { week: window(90) })],
    [{ ...plan('codex', 'Codex', null), limited: true }],
    after
  );
  assert.equal(still.limited, true);
});

test('a reading the server dropped is kept only when it expired', () => {
  const before = [
    plan('claude', 'Claude', { week: window(60) }),
    plan('grok', 'Grok Build', { fiveHours: window(40), week: window(50) })
  ];
  const gone = [plan('claude', 'Claude', null), plan('grok', 'Grok Build', null)];
  // Gone early, as after a sign-out: it may no longer be true.
  assert.deepEqual(keepExpired(before, gone, now), gone);
  const after = now + 15 * MINUTE;
  const kept = keepExpired(before, gone, after);
  assert.equal(limitRows(kept, after).waiting.length, 2);
  // It stays through later loads, until the AI reports again.
  assert.equal(
    limitRows(keepExpired(kept, gone, after + MINUTE), after + MINUTE).waiting.length,
    2
  );
  const fresh = [plan('claude', 'Claude', { week: { ...window(55), expires: after + MINUTE } })];
  assert.deepEqual(limitRows(keepExpired(kept, fresh, after), after).rows[0].windows, [
    { label: 'Weekly', left: 55, resetsAt: undefined }
  ]);
  assert.equal(nextExpiry(kept, after), undefined);
});

test('a native preview leaves room for the popup', () => {
  const read = (path: string) =>
    readFileSync(new URL('../src/lib/' + path, import.meta.url), 'utf8');
  // A native preview sits above the page and only makes room for layers with this attribute.
  assert.match(read('chats/web-preview.ts'), /\[data-bits-floating-content-wrapper\]/);
  assert.match(
    read('usage/UsagePopup.svelte'),
    /\{#if open\}[^{]*<div data-bits-floating-content-wrapper class="absolute/
  );
});

test('two sign-ins to one AI are told apart by their own labels', () => {
  const { rows } = limitRows(
    [
      plan('claude', 'Claude', { week: window(80) }, 'Default'),
      plan('claude', 'Claude', { week: window(30) }, 'bakery'),
      plan('codex', 'Codex', { week: window(10) }, 'Default')
    ],
    now
  );
  assert.deepEqual(
    rows.map((r) => [r.name, r.signIn]),
    [
      ['Claude', 'Default'],
      ['Claude', 'bakery'],
      ['Codex', undefined]
    ]
  );
});

test('a reset counts down in its two largest units and never reads zero', () => {
  const at = (ms: number) => countdown(now + ms, now);
  assert.equal(at(3 * DAY + 4 * 60 * MINUTE), '3d 4h');
  assert.equal(at(7 * DAY), '7d');
  assert.equal(at(134 * MINUTE), '2h 14m');
  assert.equal(at(60 * MINUTE), '1h');
  assert.equal(at(9 * MINUTE - 1), '9m');
  assert.equal(at(1), '1m');
});

test('tokens are listed most first, with unknown kept apart from zero', () => {
  const { rows, all } = tokenRows({
    period: '24h',
    views: [
      {
        name: 'All providers',
        totals: counts({
          requests: 6,
          tokens: 1500,
          input: 1200,
          output: 300,
          cacheRead: 900,
          cacheReadReports: 2,
          cacheWrite: 0,
          cacheWriteReports: 1
        })
      },
      { name: 'ACP', totals: counts({ reported: 0, inputReports: 0, outputReports: 0 }) },
      { name: 'LM Studio', totals: counts() },
      {
        name: 'Codex',
        totals: counts({
          tokens: 500,
          input: 400,
          output: 100,
          cacheRead: 300,
          cacheReadReports: 1
        })
      },
      {
        name: 'Claude',
        totals: counts({
          tokens: 1000,
          input: 800,
          output: 200,
          cacheRead: 600,
          cacheReadReports: 1,
          cacheWrite: 0,
          cacheWriteReports: 1
        })
      },
      { name: 'Ollama', totals: counts({ requests: 0, reported: 0 }) }
    ]
  });
  assert.deepEqual(
    rows.map((r) => [
      r.name,
      r.total.sum,
      r.input.sum,
      r.output.sum,
      r.cacheRead.sum,
      r.cacheWrite.sum
    ]),
    [
      ['Claude', 1000, 800, 200, 600, 0],
      ['Codex', 500, 400, 100, 300, null],
      ['LM Studio', 0, 0, 0, null, null],
      ['ACP', null, null, null, null, null]
    ]
  );
  // Cached tokens are part of input, so the total is input and output alone.
  assert.deepEqual(all, {
    name: 'All',
    requests: 6,
    total: { sum: 1500, from: 1 },
    input: { sum: 1200, from: 1 },
    output: { sum: 300, from: 1 },
    cacheRead: { sum: 900, from: 2 },
    cacheWrite: { sum: 0, from: 1 }
  });
});

test('a sum that leaves out requests says so, and a full or unknown one does not', () => {
  const some = counts({ requests: 6, reported: 5, tokens: 900, inputReports: 0, outputReports: 5 });
  const { rows, all } = tokenRows({
    period: '24h',
    views: [
      { name: 'All providers', totals: { ...some, requests: 7, reported: 6 } },
      { name: 'Claude', totals: some },
      { name: 'Codex', totals: counts({ tokens: 5 }) }
    ]
  });
  const [claude, codex] = rows;
  assert.deepEqual(claude.total, { sum: 900, from: 5 });
  assert.equal(partial(claude.total, claude.requests), true);
  assert.equal(partial(claude.input, claude.requests), false);
  assert.equal(partial(codex.total, codex.requests), false);
  assert.equal(partial(all!.total, all!.requests), true);
});

test('a period without requests has no rows and no totals', () => {
  const none = counts({ requests: 0, reported: 0, inputReports: 0, outputReports: 0 });
  assert.deepEqual(
    tokenRows({
      period: '7d',
      views: [
        { name: 'All providers', totals: none },
        { name: 'Claude', totals: none }
      ]
    }),
    { rows: [], all: undefined }
  );
});

test('every token figure lines up in one font, and rows alternate in a theme colour', () => {
  const popup = readFileSync(
    new URL('../src/lib/usage/UsagePopup.svelte', import.meta.url),
    'utf8'
  );
  // One snippet draws every figure, so totals and missing values share its column and font.
  assert.match(popup, /\{#snippet count\([\s\S]*?<td\s+class="[^"]*text-end[^"]*font-mono/);
  assert.equal(popup.match(/<td\b/g)?.length, 1);
  assert.doesNotMatch(popup, /<th\b[^>]*font-mono/);
  assert.match(
    popup,
    /tbody tr:nth-child\(even\) \{\s*background: color-mix\(in srgb, var\(--color-[a-z-]+\) \d%, transparent\);/
  );
});

test('only Tokens used is wider, and its headings and figures share one gap', () => {
  const popup = readFileSync(
    new URL('../src/lib/usage/UsagePopup.svelte', import.meta.url),
    'utf8'
  );
  assert.match(popup, /class:wide=\{tab === 'tokens'\}/);
  assert.match(popup, /\.popup \{\s*inline-size: min\(27rem, 100vw - 5rem\);/);
  assert.match(popup, /\.wide \{\s*inline-size: min\(29rem, 100vw - 5rem\);/);
  // At least 12px between figures, for the headings and the totals too.
  const gap = popup.match(/\.figure \{\s*padding-inline-start: ([\d.]+)rem;/);
  assert.ok(gap && Number(gap[1]) * 16 >= 12);
  assert.match(popup, /<td\s+class="figure /);
  assert.match(popup, /<th scope="col" class="figure /);
});

test('each AI in the tokens table has its own icon, and ACP or an unknown one a plug', () => {
  // The report names its rows with AI_NAME, so every name there must find its icon.
  for (const [cli, name] of Object.entries(AI_NAME))
    assert.equal(acpMark(name), cli === 'acp' ? undefined : cli, name);
  assert.equal(acpMark('Something new'), undefined);

  const popup = readFileSync(
    new URL('../src/lib/usage/UsagePopup.svelte', import.meta.url),
    'utf8'
  );
  const table = popup.slice(popup.indexOf('<table'), popup.indexOf('</table>'));
  const [rows, totals] = table.split('<tfoot>');
  // Both icons are one size and hidden from screen readers, which read the name beside them.
  assert.match(
    rows,
    /<span aria-hidden="true" class="[^"]*shrink-0[^"]*">\s*\{#if mark\}<ProviderMark id=\{mark\} size=\{15\} \/>\s*\{:else\}<Icon name="plug" size=\{15\} \/>\{\/if\}\s*<\/span>\s*<span>\{row\.name\}/
  );
  assert.doesNotMatch(totals, /ProviderMark|<Icon/);
});

test('the Usage icon keeps its place at the foot of the sidebar, just above Settings', () => {
  const foot = PLACES.filter((p) => p.group === 'app').map((p) => p.href);
  assert.deepEqual(foot.slice(-2), ['/usage', '/settings']);
  // The popup wraps the icon where it stands. It never moves it out of that list.
  const sidebar = readFileSync(new URL('../src/lib/shell/Sidebar.svelte', import.meta.url), 'utf8');
  assert.match(
    sidebar,
    /\{#each places\.filter\(\(p\) => p\.group === 'app'\) as p \(p\.href\)\}\s*\{#if p\.href === '\/usage'\}\s*<UsagePopup>/
  );
});
