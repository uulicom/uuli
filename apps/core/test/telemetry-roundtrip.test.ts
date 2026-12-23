import { test } from 'node:test';
import { createHmac, randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { useThrowawayHome } from './home.ts';
useThrowawayHome('telemetry-roundtrip');
const { upload } = await import('../src/lib/server/ai/telemetry-upload.ts');
const { payload } = await import('../src/lib/server/telemetry-payload.ts');
const { memory } = await import('@uuli/memory');

test(
  'optional local integration with a synthetic release and a disposable collector',
  { skip: process.env.UULI_TEST_COLLECTOR !== '1' },
  async () => {
    const build = 'aabbccddeeff',
      version = '0.0.16',
      platform = 'macos';
    const target = {
      build,
      version,
      channel: 'dev' as const,
      endpoint: 'http://127.0.0.1:8787',
      token: createHmac('sha256', 'synthetic-local-test-master-key-0001')
        .update(version + ':' + build + ':' + platform)
        .digest('hex')
    };
    const now = Date.now();
    const report = payload(
      target,
      {
        platform,
        arch: 'arm64',
        osVersion: '14.0',
        memoryGB: 8,
        resources: { diskGB: '20+', pressure: 'normal', rssMB: 160, freeMemory: '20+' }
      },
      'crash',
      {
        at: new Date(now).toISOString(),
        version,
        build,
        session: randomUUID(),
        request: randomUUID(),
        span: randomUUID(),
        uptimeMs: 1,
        level: 'error',
        event: 'app.interrupted',
        data: {},
        reference: 'AABBCCDDEEFF'
      },
      [],
      randomUUID(),
      now
    );
    const result = await upload(
      target,
      JSON.stringify(report),
      new AbortController().signal,
      async () => true
    );
    assert.equal(result, 'sent');
    assert.deepEqual(
      (await (await memory()).egress({ limit: 2 })).map((row) => row.pieces),
      [1, 0]
    );
  }
);
