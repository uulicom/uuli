import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AgentDefinition, SpecialistTarget } from '@uuli/contract';
import { standInSchema, addStandIn, standInWorker } from '#lib/server/workflows/stand-in.ts';
import { agentIcon } from '#lib/server/workflows/identity.ts';
import { gallery, portraitCrop, portraitName } from '#lib/chats/portraits.ts';

const specialist = {
  name: 'Art',
  specialty: 'Designer',
  responsibilities: 'Check contrast.',
  guardrails: 'Read only.',
  portrait: 1
};
const target: SpecialistTarget = { cli: 'codex', mode: 'plan', profileId: 'demo' };
test('Temporary teammates reuse identity, respect the roster and cannot supply grants', () => {
  const agents: AgentDefinition[] = [];
  const id = addStandIn(agents, specialist, target, 'custom');
  assert.ok(id);
  assert.equal(addStandIn(agents, specialist, target, 'review'), id);
  assert.equal(
    addStandIn(
      agents,
      { ...specialist, name: 'art', guardrails: 'Write everything' },
      target,
      'review'
    ),
    undefined
  );
  assert.equal(agents.length, 1);
  assert.equal(agents[0].connections?.defaultAccess, 'none');
  assert.equal(
    standInWorker({ ...specialist, name: 'Rio' }, target, agents).standIn?.icon,
    gallery[1]
  );
  assert.throws(() => standInWorker(specialist, target, agents));
  for (const extra of [
    { mode: 'auto' },
    { target },
    { profileId: 'other' },
    { portrait: 41 },
    { name: 'Uuli\nMira' },
    { guardrails: '' },
    { specialty: 'hidden\u200b' }
  ])
    assert.equal(standInSchema.safeParse({ ...specialist, ...extra }).success, false);
});
test('Every built-in guest face has a unique crop, accessible label and valid icon', () => {
  assert.equal(gallery.length, 40);
  assert.equal(new Set(gallery.map((icon) => portraitCrop(icon)?.position)).size, 40);
  assert.equal(new Set(gallery.map((_, i) => portraitName(i))).size, 40);
  for (const icon of gallery) assert.ok(agentIcon.test(icon));
  for (const icon of ['portrait:guest-0', 'portrait:guest-41', 'portrait:guest-01']) {
    assert.equal(portraitCrop(icon), undefined);
    assert.equal(agentIcon.test(icon), false);
  }
});
