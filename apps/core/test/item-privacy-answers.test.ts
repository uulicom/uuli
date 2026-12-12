// "Make it a rule" on a thing kept private before rules were topics keeps it from exactly the
// people and groups the request chose, and only a request that names no one takes the default of
// a rule naming no one (anything written for someone else). What Keep private does is said from
// that same default. docs/decisions/2026-12-09_rules-are-topics-your-ai-applies.md. Invented names.
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import type { Guardrail, RuleEffect } from '@uuli/contract';
import { useEmbedder } from '@uuli/models';
import { ownAxes } from './fake-embed.ts';
import { emptyMemory, useThrowawayHome } from './home.ts';

useThrowawayHome('item-privacy-answers', { closeMemory: true });

const { memory } = await import('@uuli/memory');
const { ITEM_PRIVACY } = await import('#lib/server/item-marks.ts');
const route = await import('../src/routes/api/item-privacy/+server.ts');

before(() => useEmbedder(ownAxes()));
after(() => useEmbedder(null));
beforeEach(() => emptyMemory());

/** A line kept private, as Keep private stored it before rules were topics. */
async function marked(id: string, label: string): Promise<void> {
  await (
    await memory()
  ).setSetting(ITEM_PRIVACY, {
    private: [{ id, kind: 'line', ref: `c:${id}`, label, words: [label.toLowerCase()], at: '' }],
    forgotten: []
  });
}

async function makeRule(body: Record<string, unknown>): Promise<Guardrail> {
  const res = (await route.POST({
    request: new Request('http://uuli.local/api/item-privacy', {
      method: 'POST',
      body: JSON.stringify({ action: 'make-rule', ...body })
    })
  } as never)) as Response;
  const out = (await res.json()) as { rule: string };
  const rule = (await (await memory()).guardrails()).find((g) => g.id === out.rule);
  assert.ok(rule, 'a rule was made');
  return rule;
}

test('the request chooses who it is kept from; the rule keeps exactly that', async () => {
  await marked('m1', 'the kiln repair quote');
  const rule = await makeRule({ id: 'm1', keptFrom: ['Ivo Brandt'], mayKnow: ['Odile Vane'] });
  assert.deepEqual(rule.people, ['Ivo Brandt']);
  assert.deepEqual(rule.except, ['Odile Vane']);
  assert.deepEqual(rule.groups, [], 'a person named: no group beside them');
});

test('a group chosen is kept; a word that is no group is dropped', async () => {
  await marked('m2', 'the allotment shed');
  const rule = await makeRule({ id: 'm2', groups: ['clients', 'the whole street'] });
  assert.deepEqual(rule.groups, ['clients']);
});

test('naming no one, it takes the default of a rule naming no one', async () => {
  await marked('m3', 'the boat loan');
  const rule = await makeRule({ id: 'm3' });
  assert.deepEqual(rule.groups, ['anyone I write to']);
});

test('what Keep private does is said from that default', async () => {
  const res = (await route.GET({
    url: new URL('http://uuli.local/api/item-privacy')
  } as never)) as Response;
  const { effect } = (await res.json()) as { effect: RuleEffect };
  assert.match(effect.people, /anything written for someone else/);
});
