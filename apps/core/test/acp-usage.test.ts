// Each ACP agent's own usage. Every name, id and path here is invented.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { beforeEach, test } from 'node:test';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('acp-usage');

const { memory } = await import('@uuli/memory');
const { ACP_PROFILE, acpAgentOf } = await import('#lib/server/ai/acp/attribution.ts');
const { recorded } = await import('#lib/server/ai/ledger.ts');
const { tokenReport, tokenSummary } = await import('#lib/server/ai/usage.ts');
const {
  ALL,
  breakdown,
  change,
  chartColors,
  earlierNote,
  goneNote,
  providerStyle,
  rowChange,
  stacks,
  UNKNOWN_ACP,
  viewRow
} = await import('#lib/usage/report.ts');
const { ONCE } = await import('../../../packages/memory/src/once.ts');
const { tokenRows } = await import('#lib/usage/glance.ts');
const { AI_NAME } = await import('#lib/chats/progress.ts');
const { ACP_PRESET_UI } = await import('#lib/settings/acp-presets.ts');

const mem = await memory();
const id = (n: number) => `${String(n).repeat(8)}-1111-4111-8111-111111111111`;
const [KIRO, KIRO_TWO, GARDEN, CLAUDE, AGY] = [1, 2, 3, 4, 5].map(id);
const connect = (profile: string, name: string, preset?: string) =>
  mem.setSetting(ACP_PROFILE + profile, {
    id: profile,
    name,
    ...(preset && { preset }),
    binary: '/invented/private-path',
    args: ['private-argument']
  });
const disconnect = (profile: string) =>
  mem.db.query('delete from settings where key=$1', [ACP_PROFILE + profile]);

type Sent = { to?: string; model?: string; tokens?: number | null; ok?: boolean };
// The one way a request is written, so the agent is kept exactly as it is in the app.
async function send(profile: string | null, { to = 'acp', model = 'm', ...done }: Sent = {}) {
  const row = { to, profile, model, tools: false, bytes: 1, pieces: null };
  const gate = { exit: 'chat', withheld: () => [] };
  const { ledgerId } = await recorded(
    { ...row, gate } as unknown as Parameters<typeof recorded>[0],
    async () => ({ ok: done.ok ?? true, tokens: done.tokens === undefined ? 10 : done.tokens })
  );
  assert.ok(ledgerId);
  return ledgerId;
}
const later = () => new Date(Date.now() + 1000);
const used = async () => {
  const [, ...views] = (await tokenReport('24h', later())).views;
  return Object.fromEntries(
    views.filter((v) => v.totals.requests).map((v) => [v.name, v.totals.tokens])
  );
};

beforeEach(async () => {
  await mem.db.query('delete from egress');
  await mem.db.query('delete from settings where starts_with(key,$1)', [ACP_PROFILE]);
});

test('each ACP agent has its own usage, and two connections of one preset share it', async () => {
  await connect(KIRO, 'Kiro', 'kiro-cli');
  await connect(KIRO_TWO, 'Kiro for work', 'kiro-cli');
  await connect(GARDEN, 'Garden helper');
  await send(KIRO, { tokens: 1 });
  await send(KIRO_TWO, { tokens: 20 });
  await send(GARDEN, { tokens: 300 });
  await send(null, { to: 'claude', tokens: 4000 });
  assert.deepEqual(await used(), { Claude: 4000, Kiro: 21, 'Garden helper': 300 });
});

test('usage keeps its agent after the connection is removed or renamed', async () => {
  await connect(KIRO, 'Kiro', 'kiro-cli');
  await connect(GARDEN, 'Garden helper');
  await send(KIRO);
  await send(GARDEN);
  await connect(GARDEN, 'Orchard helper');
  assert.deepEqual(await used(), { Kiro: 10, 'Orchard helper': 10 });
  await disconnect(KIRO);
  await disconnect(GARDEN);
  assert.deepEqual(await used(), { Kiro: 10, 'ACP agent · 33333333': 10 });
});

test('a request with no known agent is counted once, as unknown', async () => {
  await send(GARDEN);
  await send(null);
  await send('not-an-id');
  const row = await send('not-an-id');
  await mem.db.query("update egress set acp_agent='retired-preset' where id=$1", [row]);
  assert.deepEqual(await used(), { [UNKNOWN_ACP]: 40 });
});

test('a preset Uuli no longer has is one custom agent, in older rows and new ones', async () => {
  await connect(GARDEN, 'Garden helper', 'retired-preset');
  const older = await send(GARDEN, { tokens: 1 });
  await mem.db.query('update egress set acp_agent=null where id=$1', [older]);
  await mem.db.exec(ONCE.find((s) => s.name === 'egress-acp-agent')!.sql);
  await send(GARDEN, { tokens: 20 });
  const { rows } = await mem.db.query<{ acp_agent: string }>(
    'select acp_agent from egress order by seq'
  );
  assert.deepEqual(
    rows.map((r) => r.acp_agent),
    ['retired-preset', 'custom']
  );
  assert.deepEqual(await used(), { 'Garden helper': 21 });
  await disconnect(GARDEN);
  assert.deepEqual(await used(), { 'ACP agent · 33333333': 21 });
});

test('a retired preset and an active agent with one name stay apart everywhere', async () => {
  // Settings cannot see the first connection, so it lets the second take the name.
  await connect(GARDEN, 'Garden helper', 'retired-preset');
  await connect(CLAUDE, 'Garden helper');
  await connect(KIRO, 'Orchard helper');
  const older = await send(GARDEN, { tokens: 1 });
  await mem.db.query("update egress set acp_agent='retired-preset' where id=$1", [older]);
  await send(GARDEN, { tokens: 20 });
  await send(CLAUDE, { tokens: 300 });
  await send(KIRO, { tokens: 4000 });
  await mem.db.query(
    "update egress set run_id='r', workflow_id='flow', stage_id='build', agent_id='inline-1'"
  );
  const [retired, active] = ['Garden helper · 33333333', 'Garden helper · 44444444'];
  const expected = { [retired]: 21, [active]: 300, 'Orchard helper': 4000 };
  assert.deepEqual(await used(), expected);

  const report = await tokenReport('24h', later());
  const [all] = report.views;
  const sums = (rows: { name: string; tokens: number }[]) =>
    Object.fromEntries(rows.map((r) => [r.name, r.tokens]));
  assert.equal(all.totals.tokens, 4321);
  assert.deepEqual(sums(report.workflowUsage['By Agent']), expected);
  assert.deepEqual(Object.fromEntries(all.models.map((m) => [m.provider, m.tokens])), expected);
  assert.deepEqual(
    Object.fromEntries(tokenRows(report).rows.map((r) => [r.name, r.total.sum])),
    expected
  );
  const chart = stacks(report, all);
  const parts: Record<string, number> = {};
  for (const part of chart.buckets.flatMap((b) => b.parts))
    parts[part.name] = (parts[part.name] ?? 0) + part.tokens;
  assert.deepEqual(parts, expected);
  const colors = chartColors(report);
  assert.equal(new Set(chart.providers.map((name) => colors.get(name))).size, 3);

  // With one of them gone, the name is the other's alone. Neither takes the other's usage.
  await disconnect(GARDEN);
  assert.deepEqual(await used(), {
    'ACP agent · 33333333': 21,
    'Garden helper': 300,
    'Orchard helper': 4000
  });
  // Names that differ only in capitals look the same, so they show their ids too.
  await connect(KIRO, 'garden Helper');
  assert.deepEqual(await used(), {
    'ACP agent · 33333333': 21,
    'Garden helper · 44444444': 300,
    'garden Helper · 11111111': 4000
  });
});

test('an agent named like another AI is never added to it', async () => {
  await connect(CLAUDE, 'claude');
  await connect(AGY, 'Antigravity', 'agy');
  await connect(GARDEN, 'All providers');
  await send(CLAUDE, { tokens: 1 });
  await send(AGY, { tokens: 20 });
  await send(GARDEN, { tokens: 300 });
  await send(null, { to: 'claude', tokens: 4000 });
  await send(null, { to: 'agy', tokens: 50000 });
  assert.deepEqual(await used(), {
    Claude: 4000,
    Antigravity: 50000,
    'Antigravity ACP': 20,
    'claude · 44444444': 1,
    'All providers · 33333333': 300
  });
  assert.equal(providerStyle('claude · 44444444').mark, undefined);
  assert.equal(providerStyle('Antigravity ACP').mark, 'agy');
});

test('agents, models, the chart and the popup add up to one total', async () => {
  await connect(KIRO, 'Kiro', 'kiro-cli');
  await connect(GARDEN, 'Garden helper');
  await send(KIRO, { model: 'shared', tokens: 7 });
  await send(GARDEN, { model: 'shared', tokens: 50 });
  await send(GARDEN, { model: 'shared', tokens: null, ok: false });
  await send(null, { tokens: null });
  await send(null, { to: 'codex', tokens: 600 });
  const old = await send(KIRO, { model: 'shared', tokens: 3 });
  await mem.db.query("update egress set at=now()-interval '30 hours' where id=$1", [old]);
  const now = later();
  const report = await tokenReport('24h', now);
  const [all, ...views] = report.views;
  assert.equal(new Set(report.views.map((v) => v.name)).size, report.views.length);
  for (const key of ['tokens', 'requests', 'reported', 'failedWithoutCount'] as const) {
    const sum = (list: Record<typeof key, number>[]) => list.reduce((n, c) => n + c[key], 0);
    assert.equal(sum(views.map((v) => v.totals)), all.totals[key], key);
    assert.equal(sum(all.models), all.totals[key], key);
    assert.equal(sum(views.map((v) => v.previous)), all.previous[key], key);
  }
  assert.equal(all.totals.tokens, 657);
  // One model name used by two agents stays two rows, with the earlier period beside its own.
  assert.deepEqual(
    all.models
      .filter((m) => m.model === 'shared')
      .map((m) => [m.provider, m.tokens, m.requests, m.reported, m.previous.tokens]),
    [
      ['Garden helper', 50, 2, 1, 0],
      ['Kiro', 7, 1, 1, 3]
    ]
  );
  const summary = await tokenSummary('24h', now);
  assert.deepEqual(summary.totals, all.totals);
  assert.deepEqual(summary.models, all.models.slice(0, 3));
  const { rows } = breakdown(report, all, 'Providers');
  const popup = tokenRows(report);
  assert.deepEqual(
    rows.map((r) => [r.name, r.tokens]).sort(),
    popup.rows.map((r) => [r.name, r.total.sum]).sort()
  );
  // Nobody reported a count for the unknown agent, so it is a dash and never zero.
  assert.equal(popup.rows.find((r) => r.name === UNKNOWN_ACP)?.total.sum, null);
  assert.equal(popup.all?.total.sum, 657);
  const chart = stacks(report, all);
  assert.deepEqual(chart.providers.toSorted(), ['Codex', 'Garden helper', 'Kiro']);
  for (const b of chart.buckets)
    assert.equal(
      b.parts.reduce((n, p) => n + p.tokens, 0),
      b.tokens
    );
});

test('workflow groups name the agent, and temporary workers of two agents stay apart', async () => {
  await connect(KIRO, 'Kiro', 'kiro-cli');
  await connect(GARDEN, 'Garden helper');
  await send(KIRO);
  await send(GARDEN);
  await mem.db.query(
    "update egress set run_id=profile, workflow_id='flow', stage_id='build', task_id='t', agent_id='inline-1'"
  );
  const { workflowUsage } = await tokenReport('24h', later());
  const agents = workflowUsage['By Agent'];
  assert.deepEqual(agents.map((a) => a.name).sort(), ['Garden helper', 'Kiro']);
  assert.deepEqual(agents.flatMap((a) => a.models).sort(), ['Garden helper · m', 'Kiro · m']);
});

test('a custom agent never joins the step where Uuli combines the work', async () => {
  await connect(CLAUDE, 'Uuli');
  await connect(GARDEN, 'integration');
  await send(CLAUDE, { tokens: 1 });
  await send(GARDEN, { tokens: 20 });
  await mem.db.query(
    "update egress set run_id='r', workflow_id='flow', stage_id='build', agent_id='inline-1'"
  );
  const combine = await send(null, { to: 'claude', tokens: 300 });
  await mem.db.query(
    "update egress set run_id='r', workflow_id='flow', stage_id='combine', agent_id='inline-integration' where id=$1",
    [combine]
  );
  const agents = (await tokenReport('24h', later())).workflowUsage['By Agent'];
  assert.deepEqual(
    agents.map((a) => [a.name, a.tokens]),
    [
      ['Uuli', 300],
      ['integration', 20],
      ['Uuli · 44444444', 1]
    ]
  );
  assert.equal(new Set(agents.map((a) => a.key)).size, 3);
});

test('the ledger keeps a closed kind, and a report never holds a path, argument or full id', async () => {
  await connect(GARDEN, 'Garden helper');
  await connect(KIRO, 'Kiro', 'not-a-preset');
  assert.equal(await acpAgentOf(KIRO), 'custom');
  assert.equal(await acpAgentOf(AGY), undefined);
  await send(GARDEN);
  await send('invented-login', { to: 'claude' });
  const { rows } = await mem.db.query<{ to_ai: string; acp_agent: string | null }>(
    'select to_ai, acp_agent from egress order by seq'
  );
  assert.deepEqual(
    rows.map((r) => [r.to_ai, r.acp_agent]),
    [
      ['acp', 'custom'],
      ['claude', null]
    ]
  );
  await disconnect(GARDEN);
  const report = JSON.stringify(await tokenReport('24h', later()));
  for (const secret of ['private-path', 'private-argument', 'invented-login', GARDEN])
    assert.equal(report.includes(secret), false, secret);
});

// Each agent's tokens now and in the 24 hours before, with a request from before both.
type Use = [profile: string | null, now: number, before: number, sent?: Sent];
async function compared(uses: Use[]) {
  await mem.db.query('delete from egress');
  const at = (row: string, hours: number) =>
    mem.db.query('update egress set at=now()-make_interval(hours => $2) where id=$1', [row, hours]);
  await at(await send(null, { to: 'ollama' }), 72);
  for (const [profile, now, before, sent] of uses) {
    if (now) await send(profile, { ...sent, tokens: now });
    if (before) await at(await send(profile, { ...sent, tokens: before }), 30);
  }
  const report = await tokenReport('24h', later());
  const rows = (lens: 'Providers' | 'Models' | 'Features', view = ALL) =>
    Object.fromEntries(
      breakdown(
        report,
        report.views.find((v) => v.name === view)!,
        lens
      ).rows.map((row) => [
        lens === 'Models' ? row.provider + ' ' + row.name : row.name,
        [rowChange(report, row).short, row.tokens, goneNote(row)]
      ])
    );
  const hero = (name: string) => {
    const view = report.views.find((v) => v.name === name)!;
    return [
      change(report, view)?.text,
      earlierNote(report, view)?.replace(/ \(.*/, ''),
      viewRow(report, view).tokens
    ];
  };
  return { rows, hero };
}
const NO_AGENT =
  'Some requests have no agent recorded, so it can’t compare with the previous 24 hours';

test('an agent is not new or gone when requests with no known agent may be its own', async () => {
  await connect(KIRO, 'Kiro', 'kiro-cli');
  await connect(GARDEN, 'Garden helper');
  const claude: Use = [null, 30, 20, { to: 'claude' }];
  const sure = ['+50%', 30, undefined];

  // The agent was not recorded before, so the one named now may not be new.
  const fresh = await compared([[KIRO, 500, 0], [null, 0, 400], claude]);
  for (const lens of ['Providers', 'Models'] as const) {
    const m = lens === 'Models' ? ' m' : '';
    assert.deepEqual(fresh.rows(lens), {
      ['Kiro' + m]: ['–', 500, undefined],
      [UNKNOWN_ACP + m]: ['–', 0, 'No requests now · 400 tokens before'],
      ['Claude' + m]: sure
    });
  }
  // The same when only that agent is open.
  assert.deepEqual(fresh.rows('Models', 'Kiro'), { 'Kiro m': ['–', 500, undefined] });
  assert.deepEqual(fresh.rows('Features', 'Kiro'), { Chats: ['–', 500, undefined] });
  assert.deepEqual(fresh.hero('Kiro'), [NO_AGENT, undefined, 500]);
  // All providers holds every request, so its change is exact.
  assert.deepEqual(fresh.rows('Features'), { Chats: ['+26%', 530, undefined] });

  // The agent is not recorded now, so one named before may not be gone.
  const gone = await compared([[GARDEN, 0, 500], [null, 400, 0], claude]);
  for (const lens of ['Providers', 'Models'] as const) {
    const m = lens === 'Models' ? ' m' : '';
    assert.deepEqual(gone.rows(lens), {
      ['Garden helper' + m]: ['–', null, 'Not known now · 500 tokens before'],
      [UNKNOWN_ACP + m]: ['–', 400, undefined],
      ['Claude' + m]: sure
    });
  }
  assert.deepEqual(gone.rows('Features', 'Garden helper'), {
    Chats: ['–', null, 'Not known now · 500 tokens before']
  });
  assert.deepEqual(gone.hero('Garden helper'), [NO_AGENT, '500 tokens then', null]);

  // They can only widen this one.
  const more = await compared([
    [KIRO, 150, 100],
    [null, 10, 0]
  ]);
  assert.equal(more.hero('Kiro')[0], 'Up at least 50% from the previous 24 hours');
  const less = await compared([
    [KIRO, 50, 100],
    [null, 0, 10]
  ]);
  assert.deepEqual(less.hero('Kiro').slice(0, 2), [
    'Down at least 50% from the previous 24 hours',
    'At least 100 tokens then'
  ]);
});

test('requests with no known agent leave its other models and every known agent exact', async () => {
  await connect(KIRO, 'Kiro', 'kiro-cli');
  await connect(GARDEN, 'Garden helper');
  // A different model cannot be the same requests.
  const models = await compared([
    [KIRO, 500, 0, { model: 'one' }],
    [null, 0, 400, { model: 'two' }]
  ]);
  assert.equal(models.rows('Models')['Kiro one'][0], 'New');
  assert.equal(models.rows('Providers').Kiro[0], '–');
  // With every agent known, new, gone and sized changes are all exact.
  const known = await compared([
    [KIRO, 500, 0],
    [GARDEN, 0, 400]
  ]);
  assert.deepEqual(known.rows('Providers'), {
    Kiro: ['New', 500, undefined],
    'Garden helper': ['−100%', 0, 'No requests now · 400 tokens before']
  });
});

test('two agents with one name each keep their own earlier period', async () => {
  await connect(GARDEN, 'Garden helper', 'retired-preset');
  await connect(CLAUDE, 'Garden helper');
  const { rows } = await compared([
    [GARDEN, 0, 200],
    [CLAUDE, 150, 100]
  ]);
  const [retired, active] = ['Garden helper · 33333333', 'Garden helper · 44444444'];
  const drop = ['−100%', 0, 'No requests now · 200 tokens before'];
  assert.deepEqual(rows('Providers'), { [retired]: drop, [active]: ['+50%', 150, undefined] });
  assert.deepEqual(rows('Models'), {
    [retired + ' m']: drop,
    [active + ' m']: ['+50%', 150, undefined]
  });
});

// Lightness, green to red and blue to yellow, where a distance matches what the eye sees (OKLab).
function seen(hex: string) {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
  ];
}

type Report = Parameters<typeof chartColors>[0];
const colorsOf = (names: string[], tokens = 1) =>
  chartColors({
    views: [ALL, ...names].map((name) => ({ name, totals: { tokens } }))
  } as unknown as Report);
const presetName = (p: (typeof ACP_PRESET_UI)[number]) =>
  p.id === 'agy' ? p.label + ' ACP' : p.label;

test('agents in one report share a colour only when there are more agents than shades', () => {
  // These two picked the same shade when only the name decided.
  const pair = ['Garden helper', 'ACP agent · 33333333'];
  assert.equal(new Set(colorsOf(pair).values()).size, 2);
  for (const preset of ACP_PRESET_UI.map(presetName)) {
    const colors = colorsOf([...pair, preset]);
    assert.equal(new Set(colors.values()).size, 3, preset);
    assert.equal(colors.get(preset), colorsOf([preset]).get(preset), preset);
  }
  const many = Array.from({ length: 24 }, (_, i) => 'Helper ' + i);
  assert.equal(new Set(colorsOf(many.slice(0, 12)).values()).size, 12);
  assert.deepEqual(colorsOf(many), colorsOf(many.toReversed()));
  // Past the last shade they are reused evenly.
  const uses = Map.groupBy(colorsOf(many).values(), (color) => color);
  assert.deepEqual(
    [...uses.values()].map((u) => u.length),
    Array(12).fill(2)
  );
  // An agent with no tokens is not in the chart, so it takes no shade.
  assert.equal(colorsOf(pair, 0).size, 0);
  assert.match(colorsOf(['constructor']).get('constructor')!, /^(var|color-mix)\(/);
});

test('each agent has a chart colour no other AI is close to, in dark and light', () => {
  const css = readFileSync(new URL('../src/app.css', import.meta.url), 'utf8');
  for (const [theme, at] of [
    ['dark', 0],
    ['light', 1]
  ] as const) {
    const token = (name: string) => {
      const hex = [...css.matchAll(new RegExp(`--color-${name}: (#[0-9a-f]{6})\\b`, 'g'))][at]?.[1];
      assert.ok(hex, `${name} in ${theme}`);
      return seen(hex);
    };
    const colour = (value: string) => {
      const [a, b] = [...value.matchAll(/--color-([a-z0-9-]+)/g)].map((found) => token(found[1]));
      const share = Number(value.match(/(\d+)%/)?.[1] ?? 100) / 100;
      return b ? a.map((v, i) => v * share + b[i] * (1 - share)) : a;
    };
    // Every preset, then two custom agents for the shades left over.
    const agents = [...ACP_PRESET_UI.map(presetName), 'Garden helper', 'Orchard helper'];
    const builtIn = Object.values(AI_NAME).filter((name) => name !== AI_NAME.acp);
    const colors = colorsOf([...builtIn, ...agents]);
    const all = [...builtIn, ...agents].map((name) => ({ name, at: colour(colors.get(name)!) }));
    // The other AIs have set colours, so compare them only with an agent.
    for (const [i, two] of all.entries())
      for (const one of i < builtIn.length ? [] : all.slice(0, i)) {
        const apart = Math.hypot(...one.at.map((v, n) => v - two.at[n]));
        assert.ok(apart > 0.08, `${theme}: ${one.name} and ${two.name}, ${apart.toFixed(3)}`);
      }
  }
});
