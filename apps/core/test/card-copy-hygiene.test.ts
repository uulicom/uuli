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
      /\/(ChangeCard|CredentialForm|CliSetup|Dropdown|OrchestrationCard|QuestionCard|HandoffCard|PageOptions)\.svelte$|\/(platform\.svelte|toast\.svelte|api|permits\.svelte)\.ts$/.test(
        url
      )
    )
      return {
        shortCircuit: true,
        format: 'module',
        source:
          'export function answer(){} export const send=()=>{},toast=()=>{}, platform={},Refused=Error;export default ()=>{};'
      };
    if (!url.endsWith('.svelte')) return next(url, context);
    const filename = fileURLToPath(url);
    return {
      shortCircuit: true,
      format: 'module',
      source: compile(readFileSync(filename, 'utf8'), { filename, generate: 'server' }).js.code
    };
  }
});

import { readdirSync } from 'node:fs';
const { default: Card } = await import('../src/lib/permits/PermitCard.svelte');
hooks.deregister();
test('settings, file access and provider wording stay current', () => {
  for (const file of readdirSync('src/lib', { recursive: true, encoding: 'utf8' })) {
    if (!/\.(ts|svelte)$/.test(file)) continue;
    const text = readFileSync('src/lib/' + file, 'utf8');
    assert.ok(!/Settings → Clients|while Dev is open|With live reads on/.test(text), file);
    if (/permission(s|-switches)\.ts$/.test(file))
      assert.doesNotMatch(text, /connected tools for Claude|Claude can use its connected/);
  }
});
test('tool approvals show a readable title and key fields alongside inspectable exact arguments', () => {
  const ask = {
    server: 'Orchard',
    tool: 'create_issue',
    fields: [
      {
        name: 'arguments',
        value: JSON.stringify({ title: 'New trees', description: 'x'.repeat(520) })
      }
    ]
  };
  const html = render(Card, { props: { ask } as never }).body;
  assert.match(html, /Create issue/);
  assert.match(html, /New trees.*<details.*Technical details.*create_issue.*xxxxx/s);
});
