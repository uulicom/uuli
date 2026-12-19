import assert from 'node:assert/strict';
import { test } from 'node:test';
import { firewallComparison, firewallState } from '../src/lib/firewall.ts';

const at = '2026-01-01T12:00:00Z';
const attempted = '2026-01-01T12:00:01Z';
const before = {
  at: '2026-01-01T11:59:00Z',
  findings: [{ id: 'firewall', firewall: 'off' as const }]
};
const check = (out: string, ok = true) =>
  firewallComparison(
    before,
    {
      at,
      findings: [{ id: 'firewall', firewall: firewallState({ ok, out }) }]
    },
    attempted
  );

test('fresh firewall check shows the previous switch, result and report time', () => {
  assert.deepEqual(check('Firewall is enabled. (State = 1)\n'), {
    before: 'off',
    result: 'on',
    at
  });
  assert.equal(check('Firewall is disabled. (State = 0)').result, 'off');
  assert.equal(check('Firewall is enabled. (State = 2)').result, 'on');
});

test('failed command and ambiguous output stay unverified', () => {
  assert.equal(check('Firewall is enabled.', false).result, 'unverified');
  for (const out of ['', 'unknown', 'Firewall is enabled. (State = 0)', 'not enabled'])
    assert.equal(check(out).result, 'unverified');
});

test('failed request, stale data and missing finding cannot confirm the switch', () => {
  for (const report of [null, before])
    assert.deepEqual(firewallComparison(before, report, attempted), {
      before: 'off',
      result: 'unverified',
      at: attempted
    });
  assert.equal(firewallComparison(before, { at, findings: [] }, attempted).result, 'unverified');
});

import { requestFirewall } from '../src/lib/server/firewall-action.ts';

const origin = 'http://127.0.0.1:3300';
const request = (source = origin, action = 'enable-firewall') =>
  new Request(origin + '/api/defender', {
    method: 'POST',
    headers: { origin: source, 'content-type': 'application/json', 'x-uuli-action': action }
  });
const disabled = { ok: true, stdout: 'Firewall is disabled. (State = 0)', stderr: '' };

test('no command for a foreign origin or missing action header', async () => {
  let calls = 0;
  for (const req of [request('https://example.org'), request(origin, '')]) {
    assert.equal(
      await requestFirewall(req, origin, async () => {
        calls++;
        return disabled;
      }),
      'refused'
    );
  }
  assert.equal(calls, 0);
});

test('only a fresh off reading permits the fixed enable command', async () => {
  for (const stdout of ['Firewall is enabled.', 'unknown']) {
    const calls: string[][] = [];
    const outcome = await requestFirewall(request(), origin, async (file, args) => {
      calls.push([file, ...args]);
      return { ...disabled, stdout };
    });
    assert.equal(outcome, stdout === 'unknown' ? 'unverified' : 'on');
    assert.deepEqual(calls, [
      ['/usr/libexec/ApplicationFirewall/socketfilterfw', '--getglobalstate']
    ]);
  }
});

test('admin request is fixed, single-flight and retryable after cancellation or failure', async () => {
  for (const [stderr, expected] of [
    ['cancelled (-128)', 'cancelled'],
    ['denied', 'failed'],
    ['', 'requested']
  ]) {
    const calls: string[][] = [];
    const run = async (file: string, args: string[]) => {
      calls.push([file, ...args]);
      return calls.length === 1 ? disabled : { ok: !stderr, stdout: '', stderr };
    };
    const first = requestFirewall(request(), origin, run);
    assert.equal(await requestFirewall(request(), origin, run), 'busy');
    assert.equal(await first, expected);
    assert.deepEqual(calls, [
      ['/usr/libexec/ApplicationFirewall/socketfilterfw', '--getglobalstate'],
      [
        '/usr/bin/osascript',
        '-e',
        'do shell script "/usr/libexec/ApplicationFirewall/socketfilterfw --setglobalstate on" with prompt "Uuli wants to turn on the macOS firewall." with administrator privileges'
      ]
    ]);
  }
});
