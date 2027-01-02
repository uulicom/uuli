import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, delimiter } from 'node:path';
import { useThrowawayHome } from './home.ts';
import type { ChatProfile } from '#lib/chats/models.ts';
useThrowawayHome('provider-discovery', { scan: true });
const home = process.env.UULI_SCAN_HOME!;
const bin = join(home, 'bin');
mkdirSync(bin);
process.env.PATH = bin + delimiter + process.env.PATH;
process.env.UULI_APP = '1';
process.env.VITE_UULI_DESKTOP_DEV = 'daily';
const agent = { cli: 'claude' as const, profileDir: join(home, '.claude') };
mkdirSync(agent.profileDir);
writeFileSync(join(agent.profileDir, 'settings.json'), '{}');
writeFileSync(join(bin, 'claude'), '', { mode: 0o700 });
const homes = await import('#lib/server/homes.ts');
mock.module('#lib/server/homes.ts', { exports: { ...homes, macDesktop: () => true } });
// Stub the process boundary. The SDK handshake must finish without consuming a prompt.
let sdkReads = 0;
mock.module('@anthropic-ai/claude-agent-sdk', {
  exports: {
    query: ({ options }: { options: Record<string, unknown> }) => {
      assert.equal(options.strictMcpConfig, true);
      assert.deepEqual(options.settingSources, []);
      assert.deepEqual(options.tools, []);
      return {
        supportedModels: async () => {
          sdkReads++;
          return [
            {
              value: 'future',
              displayName: 'Future',
              resolvedModel: 'claude-future-2',
              supportedEffortLevels: ['low', 'max']
            }
          ];
        },
        close() {}
      };
    }
  }
});
mock.module('#lib/server/ai/provider-temp.ts', {
  exports: { providerTemp: () => home, releaseProviderTemp: () => {} }
});
await import('./no-codex-system-files.ts');
const { memory } = await import('@uuli/memory');
const mem = await memory();
const { validChoice, idOf, workerTarget, checkedChoice, catalog, refreshProfile } =
  await import('#lib/server/chat-models.ts');
const { workerTargets } = await import('#lib/server/workflows/spec.ts');
const { withPin } = await import('#lib/chats/models.ts');
const { nativeModels, rememberModels, metadata, refreshOnce } =
  await import('#lib/server/ai/model-catalog.ts');
const { providerDrivers } = await import('#lib/server/ai/provider-driver.ts');
const { capabilities } = await import('#lib/server/ai/acp/registry.ts');
const { useAgyModelLister, listAgyModels, resolveAgyModel } =
  await import('#lib/server/ai/antigravity.ts');
const { useLmStudioTransport } = await import('#lib/server/ai/lmstudio.ts');
const { claudeIssue } = await import('#lib/server/ai/provider-issue.ts');
const access = { agent, aiReadsText: true, sources: {}, folders: [] };
await mem.setSetting('access', access);
const empty = { model: '', effort: '' };
const p: ChatProfile = {
  id: idOf(agent),
  cli: 'claude',
  models: [],
  label: 'Test',
  saved: empty,
  inherited: empty
};

test('a worker can review and route an explicit Claude ID before it appears in discovery', async () => {
  const override = { model: 'claude-opus-5-6', effort: 'high' };
  const [target] = workerTargets(
    { provider: 'claude', model: override.model, reasoning: override.effort },
    [p]
  );
  assert.equal(target.model, override.model);
  const choice = await checkedChoice({ profile: p.id, override }, 'worker');
  const route = await workerTarget(agent, choice);
  assert.equal(route.model, override.model);
  assert.equal(route.effort, 'high');
  for (const model of [
    '--model',
    'claude-a b',
    'claude-foo\n',
    'claude-$(id)',
    'claude-x;',
    'claude-' + 'a'.repeat(130)
  ])
    assert.equal(validChoice(p, { model, effort: '' }), null);
  assert.equal(claudeIssue('model_not_found'), 'claude-model');
  assert.equal(claudeIssue('unsupported reasoning level'), 'claude-effort');
  assert.equal(
    workerTargets({ provider: 'claude', model: override.model, reasoning: 'persistent' }, [p])
      .length,
    0
  );
  assert.equal(
    workerTargets({ provider: 'claude', model: override.model }, [{ ...p, limited: true }]).length,
    0
  );
});

test('SDK rows preserve aliases, wire IDs, labels and supported effort without copying raw data', async () => {
  const data = nativeModels('claude', [
    {
      value: 'opus',
      resolvedModel: 'claude-next',
      displayName: 'Next',
      supportedEffortLevels: ['high', 'max'],
      description: 'private',
      isDefault: true
    },
    { value: '--flag' },
    {
      value: 'test',
      displayName: 'bad\nlabel',
      supportsEffort: false,
      supportedEffortLevels: ['max']
    }
  ]);
  assert.deepEqual(
    data.models.map((m) => m.id),
    ['opus', 'claude-next', 'test']
  );
  assert.deepEqual(data.models[1].efforts, ['high', 'max']);
  assert.deepEqual(data.models[2].efforts, []);
  assert.doesNotMatch(JSON.stringify(data), /private|bad|flag/);
  await rememberModels(agent, data);
  await rememberModels(agent, { models: [] });
  const profile = (await catalog()).profiles.find((row) => row.id === p.id)!;
  assert.equal(profile.inherited.model, 'opus');
  assert.equal(profile.models[0].label, 'Next');
  const codex = nativeModels('codex', [
    { id: 'hidden', hidden: true },
    {
      model: 'next',
      supportedReasoningEfforts: [{ reasoningEffort: 'deep' }, { reasoningEffort: 'persistent' }],
      defaultReasoningEffort: 'persistent',
      isDefault: true
    }
  ]);
  assert.equal(codex.current, 'next');
  assert.deepEqual(codex.models, [
    { id: 'next', efforts: ['deep', 'persistent'], defaultEffort: 'deep' }
  ]);
});

test('manual SDK discovery uses the chosen profile, preserves defaults and retains the last successful response', async (t) => {
  const { useCliRunner } = await import('#lib/server/ai/run.ts');
  t.after(() => useCliRunner(null));
  const { POST } = await import('../src/routes/api/chat-models/+server.ts');
  const refresh = async () =>
    await (
      await POST({
        request: new Request('http://localhost/api/chat-models', {
          method: 'POST',
          body: JSON.stringify({ refresh: p.id })
        })
      } as Parameters<typeof POST>[0])
    ).json();
  useCliRunner(async (run) => {
    assert.equal(run.agent.profileDir, agent.profileDir);
    assert.equal(run.input, '');
    assert.equal(run.native, undefined);
    const ok = await run.driver!({
      start: () => assert.fail(),
      signal: new AbortController().signal,
      executable: 'fixture',
      env: {},
      emit: () => assert.fail()
    });
    return { code: ok ? 0 : 1, stdout: '', stderr: '', timedOut: false };
  });
  assert.deepEqual(await refresh(), { ok: true });
  assert.equal(sdkReads, 1);
  useCliRunner(async () => ({ code: 1, stdout: '', stderr: 'private', timedOut: false }));
  assert.deepEqual(await refresh(), { ok: false });
  const profile = (await catalog()).profiles.find((row) => row.id === p.id)!;
  assert.deepEqual(
    profile.models.map((m) => m.id),
    ['future', 'claude-future-2']
  );
  assert.equal(profile.discovery, 'cached');
  assert.deepEqual(profile.saved, empty);
  assert.doesNotMatch(JSON.stringify(profile), /private/);
});

test('prompt-free discovery records the provider before it starts and never writes provider data to the ledger', async () => {
  const secret = 'synthetic provider metadata';
  assert.equal(
    await metadata(agent, async () => {
      const [row] = await mem.egress({ limit: 1 });
      assert.equal(row.purpose, 'provider-models');
      assert.equal(row.to, 'claude');
      assert.equal(row.ok, null);
      assert.equal(row.bytes, 0);
      return secret;
    }),
    secret
  );
  const [row] = await mem.egress({ limit: 1 });
  assert.equal(row.ok, true);
  assert.ok(!JSON.stringify(row).includes(secret));
});

test('private mode blocks both a direct probe and a profile refresh', async () => {
  await mem.setSetting('access', { ...access, privateMode: true });
  try {
    await assert.rejects(refreshProfile(p.id));
    assert.equal(await metadata(agent, async () => assert.fail()), undefined);
    assert.deepEqual((await catalog()).profiles, []);
  } finally {
    await mem.setSetting('access', access);
  }
  let starts = 0;
  const launch = () =>
    refreshOnce(agent, async () => {
      starts++;
      return true;
    });
  assert.deepEqual(await Promise.all([launch(), launch()]), [true, true]);
  assert.equal(starts, 1);
});

test('Antigravity caches isolated exact wire variants, survives failed refresh and restores after restart', async () => {
  const one = { cli: 'agy' as const, profileDir: 'one' };
  const two = { ...one, profileDir: 'two' };
  let down = false;
  useAgyModelLister(async (a) =>
    down
      ? null
      : a.profileDir === 'one'
        ? 'future Future\nfuture-HIGH Future (High)\nfuture-low Future (Low)'
        : 'plain Plain'
  );
  try {
    await Promise.all([listAgyModels(one), listAgyModels(two)]);
    down = true;
    assert.equal((await listAgyModels(one, true))[0].id, 'future');
    assert.deepEqual(resolveAgyModel('future', 'high', one), { model: 'future-HIGH' });
    assert.deepEqual(resolveAgyModel('future', 'high', two), { model: 'future', effort: 'high' });
    assert.deepEqual((await listAgyModels(two))[0].efforts, []);
    assert.throws(() => resolveAgyModel('future', 'medium', one));
  } finally {
    useAgyModelLister(null);
  }
  await rememberModels(one, {
    models: [{ id: 'future', efforts: ['high'], defaultEffort: 'high' }],
    wires: [['future', 'high', 'future-HIGH']]
  });
  await listAgyModels(one);
  assert.deepEqual(resolveAgyModel('future', 'high', one), { model: 'future-HIGH' });
});

test('Grok reads safe reasoning levels that were not known at build time', async () => {
  const dir = join(home, '.grok-fixture');
  mkdirSync(dir);
  writeFileSync(
    join(dir, 'models_cache.json'),
    JSON.stringify({
      models: {
        g: {
          info: {
            id: 'new-grok',
            hidden: false,
            supports_reasoning_effort: true,
            reasoning_efforts: [{ value: 'deep', default: true }, { value: '--bad' }]
          }
        }
      }
    })
  );
  const { models } = await providerDrivers.grok.discoverModels({ profileDir: dir });
  assert.deepEqual(models, [{ id: 'new-grok', efforts: ['deep'], defaultEffort: 'deep' }]);
});

test('ACP keeps bounded labels, group choices and reasoning separate from legacy and modes', () => {
  const info = capabilities(
    undefined,
    {},
    {
      configOptions: [
        {
          id: 'm',
          type: 'select',
          category: 'model',
          currentValue: 'new',
          options: [{ options: [{ value: 'new', name: 'New model' }, { value: '--bad' }] }]
        },
        {
          id: 'depth',
          category: 'thought_level',
          type: 'select',
          currentValue: 'deep',
          options: [{ value: 'deep' }, { value: '--unsafe' }]
        },
        { id: 'mode', category: 'mode', type: 'select', options: [{ value: 'auto' }] }
      ]
    }
  );
  assert.deepEqual(info.labels, [['new', 'New model']]);
  assert.deepEqual(info.reasoning, { id: 'depth', current: 'deep', values: ['deep'] });
  assert.deepEqual(
    capabilities(
      undefined,
      {},
      { models: { availableModels: [{ modelId: 'old', name: 'Legacy' }] } }
    ).labels,
    [['old', 'Legacy']]
  );
  assert.equal(validChoice({ ...p, cli: 'acp' }, { model: 'new', effort: '' }), null);
});

test(
  'ACP refresh refuses changed binaries and a late update cannot bring a removed profile back',
  { skip: process.platform === 'win32' },
  async (t) => {
    const {
      pinLaunch,
      saveRegistration,
      registrations,
      asAgent,
      disconnect,
      cacheAcpModels,
      registration
    } = await import('#lib/server/ai/acp/registry.ts');
    const { useCliRunner } = await import('#lib/server/ai/run.ts');
    let starts = 0;
    useCliRunner(async () => {
      starts++;
      throw Error();
    });
    t.after(() => useCliRunner(null));
    const binary = join(bin, 'fictional-acp');
    writeFileSync(binary, 'fixture', { mode: 0o700 });
    const launch = await pinLaunch({ name: 'Example', binary, args: ['acp'] });
    await saveRegistration(
      launch,
      capabilities(
        undefined,
        {},
        {
          configOptions: [
            {
              id: 'thought_level',
              type: 'select',
              currentValue: 'low',
              options: [{ value: 'low' }, { value: 'deep' }]
            }
          ]
        }
      )
    );
    const [entry] = await registrations();
    const initial = (await catalog()).profiles.find((row) => row.id === idOf(asAgent(entry.id)))!;
    assert.deepEqual(initial.models, []);
    assert.deepEqual(validChoice(initial, { model: '', effort: 'deep' }), {
      model: '',
      effort: 'deep'
    });
    assert.equal(validChoice(initial, { model: 'invented', effort: 'deep' }), null);
    assert.equal(validChoice(initial, { model: '', effort: 'invented' }), null);
    const live = capabilities(
      undefined,
      { mcpCapabilities: { http: true } },
      {
        models: { currentModelId: 'apple', availableModels: [{ modelId: 'apple', name: 'Apple' }] }
      }
    );
    await cacheAcpModels(entry, live);
    const current = (await registration(entry.id))!;
    assert.equal(current.connection.http, false);
    assert.equal(current.connection.current, 'apple');
    const id = idOf(asAgent(entry.id));
    writeFileSync(binary, 'changed fixture');
    assert.equal(await refreshProfile(id), false);
    const profile = (await catalog()).profiles.find((p) => p.id === id)!;
    assert.equal(profile.discovery, 'verify');
    assert.equal(profile.models[0].label, 'Apple');
    assert.equal(starts, 0);
    await disconnect(entry.id);
    await cacheAcpModels(current, live);
    assert.equal(await registration(entry.id), undefined);
  }
);

test('a stopped local server keeps the last list while an empty server reports empty', async () => {
  const load = () => providerDrivers.lmstudio.discoverModels({});
  try {
    useLmStudioTransport(async () =>
      Response.json({ models: [{ type: 'llm', key: 'local', display_name: 'Local' }] })
    );
    assert.equal((await load()).models[0].id, 'local');
    useLmStudioTransport(async () => {
      throw Error('offline');
    });
    const offline = await load();
    assert.equal(offline.discovery, 'offline');
    assert.equal(offline.models[0].id, 'local');
    useLmStudioTransport(async () => Response.json({ models: [] }));
    assert.equal((await load()).discovery, 'empty');
    assert.deepEqual(withPin([], 'pinned', true), [{ value: 'pinned', label: 'pinned (offline)' }]);
  } finally {
    useLmStudioTransport(null);
  }
});
