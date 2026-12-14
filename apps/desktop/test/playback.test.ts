import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const script = readFileSync(new URL('../src-tauri/src/pill/playback.js', import.meta.url), 'utf8');
const during = runInNewContext(script + '\nduringDictation');
const playing = { session: 'one', item: 'playing', state: 1 };
const paused = { session: 'one', item: 'paused', state: 2 };
type Snapshot = typeof playing | null;

function commands(states: Snapshot[], held = true, accepted = true) {
  const calls: (number | string)[] = [];
  during({
    snapshot: () => states.shift(),
    held: () => held,
    send: (command: number) => {
      calls.push(command);
      return accepted;
    },
    wait: () => calls.push('release'),
    delay: () => {}
  });
  return calls;
}

test('only active playback at the start of a held dictation can be paused', () => {
  assert.deepEqual(commands([null]), []);
  assert.deepEqual(commands([paused]), []);
  assert.deepEqual(commands([playing], false), []);
  assert.deepEqual(commands([playing, paused]), []);
  assert.deepEqual(commands([playing, playing], true, false), [1]);
});

test('resume waits for release and confirmed pause of the same item, including a delayed pause', () => {
  assert.deepEqual(commands([playing, playing, playing, null, paused, paused]), [1, 'release', 0]);
  assert.deepEqual(commands([playing, playing, playing]), [1]);
  for (const changed of [
    null,
    playing,
    { ...paused, session: 'two' },
    { ...paused, item: 'changed' }
  ]) {
    assert.deepEqual(commands([playing, playing, paused, changed]), [1, 'release']);
  }
});
