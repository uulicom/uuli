import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { useThrowawayHome } from './home.ts';

const dir = useThrowawayHome('telemetry-roundtrip');
const { openHistory } = await import('#lib/server/diagnostic-store.ts');
const { record, withHistory } = await import('#lib/server/diagnostics.ts');
const { prepareTelemetry, changeSharing, sharingStatus } = await import('#lib/server/telemetry.ts');
const { memory } = await import('@uuli/memory');

test(
  'opt-in through automatic delivery, local receipt and egress ledger',
  { skip: process.env.UULI_TEST_COLLECTOR !== '1', timeout: 65000 },
  async () => {
    // Never accept a remote host, a real release or an existing profile for this test.
    const endpoint = process.env.UULI_TELEMETRY_URL ?? 'http://127.0.0.1:8787';
    assert.match(endpoint, /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/);
    process.env.UULI_TELEMETRY_URL = endpoint;
    const db = openHistory(join(dir, 'Diagnostics'));
    try {
      await withHistory(db, async () => {
        const begin = prepareTelemetry(db);
        assert.ok(begin);
        await begin(() => true);
        assert.equal((await sharingStatus()).enabled, false);
        const { postActivity } = await import('#lib/server/ai/telemetry-upload.ts');
        assert.equal(await postActivity(async () => true), 'sent');
        const activity = await (await memory()).egress({ limit: 2 });
        assert.equal(activity.length, 2);
        assert.ok(
          activity.every(
            (row) =>
              row.purpose === 'telemetry' && row.pieces === 0 && row.to === new URL(endpoint).host
          )
        );
        assert.equal(await changeSharing(true, false), true);
        const reference = 'AABBCCDDEEFF';
        const hashedFile = 'abcdef012345';
        record('app.crash', { signalOrCode: -1, hashedFile, line: 41, reference }, 'error', []);
        // Let the real debounce, consent check, challenge and upload complete.
        const deadline = Date.now() + 50000;
        let last = (await sharingStatus()).last;
        while (!last && Date.now() < deadline) {
          await wait(300);
          last = (await sharingStatus()).last;
        }
        assert.ok(last, 'No receipt from the local collector');
        const report = JSON.parse(last);
        assert.equal(report.reference, reference);
        assert.equal(report.app.channel, 'dev');
        assert.equal(report.summary.topFrame, hashedFile + ':41');
        const entries = await (await memory()).egress({ limit: 2 });
        assert.deepEqual(
          entries.map((row) => row.pieces),
          [1, 0]
        );
        assert.ok(
          entries.every((row) => row.purpose === 'telemetry' && row.to === new URL(endpoint).host)
        );
        await changeSharing(false, false);
      });
    } finally {
      db.close();
    }
  }
);
