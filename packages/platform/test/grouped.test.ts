import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runGrouped } from '../src/grouped.ts';

test(
  'a supervised process follows renewal once and stops at the new deadline',
  { skip: process.platform === 'win32' },
  async () => {
    let checks = 0;
    const result = await runGrouped(process.execPath, ['-e', 'setInterval(()=>{},5000)'], {
      cwd: process.cwd(),
      env: {},
      ms: 80,
      onGroup: () => {},
      renewFor: () => (++checks === 1 ? 140 : 0)
    });
    assert.equal(checks, 2);
    assert.equal(result.timedOut, true);
    assert.ok(result.ms >= 200);
  }
);

test(
  'an ordinary command timeout cannot be extended',
  { skip: process.platform === 'win32' },
  async () => {
    let checks = 0;
    const result = await runGrouped(process.execPath, ['-e', 'setInterval(()=>{},5000)'], {
      cwd: process.cwd(),
      env: {},
      ms: 80,
      renewFor: () => {
        checks++;
        return 0;
      }
    });
    assert.equal(checks, 0);
    assert.equal(result.timedOut, true);
  }
);

test(
  'a command without a deadline streams until Stop',
  { skip: process.platform === 'win32' },
  async () => {
    const stop = new AbortController();
    const output: string[] = [];
    const run = await runGrouped(
      process.execPath,
      ['-e', "console.log('building');setInterval(()=>{},5000)"],
      {
        cwd: process.cwd(),
        env: {},
        ms: null,
        signal: stop.signal,
        onOutput: (text) => {
          output.push(text);
          stop.abort();
        }
      }
    );
    assert.equal(run.timedOut, false);
    assert.ok(run.signal);
    assert.equal(run.out, 'building\n');
    assert.equal(output.join(''), run.out);
  }
);
