// The scan hands every deep switch to its scanners: a switch dropped on the way reads as off.
// A stand-in scanner records what it was given; nothing on this Mac is read.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEEP_SWITCHES, type AccessChoice, type DeepChoice } from '@uuli/contract';
import { runScan } from '../src/scan.ts';
import type { Scanner } from '../src/types.ts';
import { tempHome } from './helpers.ts';

test('the scan hands every deep switch to its scanners', async () => {
  const { home, cleanup } = tempHome();
  try {
    let seen: DeepChoice | undefined;
    const recorder: Scanner = {
      kind: 'agents',
      label: 'Recorder',
      reads: 'Nothing',
      async run(ctx) {
        seen = ctx.deep;
        return [];
      }
    };
    const every = Object.fromEntries(DEEP_SWITCHES.map((k) => [k, true])) as Required<DeepChoice>;
    const choice: AccessChoice = { sources: { agents: true }, folders: [], deep: every };
    await runScan(choice, () => {}, { home, scanners: { agents: recorder } });
    for (const key of DEEP_SWITCHES) assert.equal(seen?.[key], true, `${key} reaches the scanner`);
  } finally {
    cleanup();
  }
});
