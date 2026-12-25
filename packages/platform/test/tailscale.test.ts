import assert from 'node:assert/strict';
import { test } from 'node:test';
import { privateInterface } from '../src/actions/tailscale.ts';
const local = ['127.0.0.1', '172.20.7.8', '100.100.69.1'].map((address) => ({
  address,
  internal: address === '127.0.0.1',
  family: 'IPv4' as const
}));
const status = (ip: string) =>
  JSON.stringify({
    BackendState: 'Running',
    Self: { TailscaleIPs: [ip], DNSName: 'desktop.test.ts.net.' }
  });
test('a tunnel must belong to this computer, with local network access a separate choice', () => {
  assert.deepEqual(privateInterface(local, status('100.100.69.1'), false), {
    ip: '100.100.69.1',
    host: 'desktop.test.ts.net'
  });
  assert.equal(privateInterface(local, status('100.100.69.2'), false), undefined);
  assert.equal(privateInterface(local, 'invalid', false), undefined);
  assert.deepEqual(privateInterface(local, '', true), { ip: '172.20.7.8', host: '172.20.7.8' });
});
