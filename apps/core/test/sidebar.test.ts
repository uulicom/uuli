import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chatSetupAction } from '../src/lib/no-ai.ts';
import { groupCount, placeNotices, PLACES } from '../src/lib/shell/places.ts';

test('chat and folder menus take an unconfigured Linux login to the right settings section', () => {
  assert.equal(chatSetupAction(), undefined);
  assert.deepEqual(chatSetupAction('private-mode'), {
    href: '/settings#private-mode',
    label: 'Review Private mode'
  });
  assert.deepEqual(chatSetupAction('connect'), {
    href: '/settings#primary',
    label: 'Choose an AI for chat'
  });
});

test('Tasks and ordinary open items do not open Your Mac', () => {
  const notices = placeNotices(3, [{ kind: 'ask' }, { kind: 'plan' }]);
  assert.equal(groupCount('mac', notices), 0);
  assert.equal(notices['/list']?.count, 3);
});

test('Defender warnings open Your Mac and disappear once cleared', () => {
  const notices = placeNotices(4, [{ kind: 'scam' }, { kind: 'promise' }, { kind: 'scam' }]);
  assert.equal(notices['/defender']?.count, 2);
  assert.equal(groupCount('mac', notices), 2);
  assert.equal(groupCount('mac', placeNotices(4, [{ kind: 'promise' }])), 0);
});

test('a notification on any Mac page counts toward its group', () => {
  for (const place of PLACES) {
    const notices = { [place.href]: { count: 1, label: 'notification' } };
    assert.equal(groupCount('mac', notices), place.group === 'mac' ? 1 : 0, place.label);
  }
});

test('the retired Make screen is absent from navigation and jump results', () => {
  assert.ok(!PLACES.some((p) => p.href === '/make'));
});

test('the Usage page is found by its name, its old name and its limits', () => {
  const usage = PLACES.find((p) => p.href === '/usage')!;
  assert.equal(usage.label, 'Usage');
  for (const q of ['token usage', 'tokens', 'limits', 'remaining'])
    assert.ok(usage.words.includes(q), q);
});
