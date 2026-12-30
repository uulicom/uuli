import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';
import { compile } from 'svelte/compiler';
import { render } from 'svelte/server';

const hooks = registerHooks({
  load(url, context, next) {
    if (
      /\/(api\.ts|sidebar-runs\.svelte\.ts|platform\.svelte\.ts|LaunchProject\.svelte|StandIn\.svelte|permits\.svelte\.ts)$/.test(
        url
      )
    )
      return {
        shortCircuit: true,
        format: 'module',
        source:
          'export function answer(){} export const platform={projectDesktop:true},refreshRuns=()=>{},Refused=Error,BuildRefused=Error;export default ()=>{};'
      };
    if (!url.endsWith('.svelte')) return next(url, context);
    const filename = fileURLToPath(url);
    return {
      shortCircuit: true,
      format: 'module',
      source: compile(
        url.endsWith('/Dropdown.svelte')
          ? '<script>let {label,options}=$props()</script><button>{label}</button>{#each options as opt}<span>{opt.label}</span>{/each}'
          : readFileSync(filename, 'utf8'),
        { filename, generate: 'server' }
      ).js.code
    };
  }
});

const { default: Card } = await import('../src/lib/permits/HandoffCard.svelte');
hooks.deregister();
const profile = {
  cli: 'codex',
  profileId: 'orchard',
  label: 'Orchard',
  model: 'spring',
  effort: 'low',
  models: [{ id: 'spring', efforts: ['low', 'high'] }]
};
const batch = {
  provider: 'Codex',
  title: 'Orchard plan',
  developer: 'isolated',
  providerSpec: { provider: 'codex', model: 'spring' },
  providers: [profile],
  workerProfiles: [profile],
  tasks: ['Map the orchard', 'Check fruit trees', 'Plan the harvest', 'Review the plan'].map(
    (title) => ({
      title,
      brief: 'Check assigned trees.',
      cli: 'codex',
      profileId: 'orchard',
      workerChoice: profile
    })
  ),
  envelope: {
    maxConcurrency: 4,
    approvedProviders: [profile],
    posture: 'ask',
    project: { path: 'Orchard' },
    allowLocalPreviews: false
  }
};
test('four teammates share one access choice and a collapsed customization section', () => {
  const html = render(Card, { props: { ask: {}, batch } as never }).body;
  assert.doesNotMatch(html, /Unnamed worker|Auto for all/);
  assert.match(html, /Customize teammates &amp; access|Customize teammates & access/);
  assert.match(html, /Auto in isolated copies/);
  assert.ok(html.indexOf('Customize teammates') < html.indexOf('Provider for Map the orchard'));
  assert.match(html, /Approve &amp; start|Approve & start/);
});
