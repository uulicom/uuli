import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const script = readFileSync(new URL('../src-tauri/src/pill/playback.js', import.meta.url), 'utf8');
const during = runInNewContext(script + '\nduringDictation');
const playing = { session: 'one', item: 'playing', state: 1 };
const paused = { session: 'one', item: 'paused', state: 2 };
type Snapshot = typeof playing | null;

function run(states: Snapshot[], held = true, accepted = true) {
  const calls: (number | string)[] = [];
  const reason = during({
    snapshot: () => states.shift(),
    held: () => held,
    send: (command: number) => {
      calls.push(command);
      return accepted;
    },
    wait: () => calls.push('release'),
    delay: () => {}
  });
  return { calls, reason };
}

function commands(...args: Parameters<typeof run>) {
  return run(...args).calls;
}

test('only active playback at the start of a held dictation can be paused', () => {
  assert.deepEqual(commands([null]), []);
  assert.deepEqual(commands([paused]), []);
  assert.deepEqual(commands([playing], false), []);
  assert.deepEqual(commands([playing, paused]), []);
  assert.deepEqual(commands([playing, playing], true, false), [1]);
});

test('resume waits for release and confirmed pause of the same item, including a delayed pause', () => {
  assert.deepEqual(commands([playing, playing, playing, null, paused, paused, paused]), [
    1,
    'release',
    0
  ]);
  assert.deepEqual(commands([playing, playing, playing]), [1]);
  for (const changed of [
    null,
    playing,
    { ...paused, session: 'two' },
    { ...paused, item: 'changed' }
  ]) {
    assert.deepEqual(commands([playing, playing, paused, paused, changed]), [1, 'release']);
  }
});

test('the paused identifier can arrive before or after its playback state', () => {
  const ahead = { ...playing, item: paused.item };
  const behind = { ...paused, item: playing.item };
  for (const transition of [ahead, behind]) {
    assert.deepEqual(run([playing, playing, transition, paused, paused, paused, playing]), {
      calls: [1, 'release', 0],
      reason: 'resumed'
    });
  }
  assert.deepEqual(commands([playing, playing, ahead, ahead, ahead, paused, paused, paused]), [1]);
  assert.deepEqual(
    commands([playing, playing, ahead, { ...paused, item: 'another' }, paused]),
    [1]
  );
});

test('release tolerates missing status but never switches targets or double-plays', () => {
  const start = [playing, playing, paused, paused];
  assert.deepEqual(run([...start, null, null, paused, null, paused, playing]), {
    calls: [1, 'release', 0],
    reason: 'resumed'
  });
  assert.deepEqual(run([...start, null, { ...paused, item: 'another' }, paused]), {
    calls: [1, 'release'],
    reason: 'item-changed'
  });
  assert.deepEqual(run([...start, null, { ...paused, session: 'another' }, paused]), {
    calls: [1, 'release'],
    reason: 'player-changed'
  });
  assert.deepEqual(run([...start, ...Array(7).fill(null), paused]), {
    calls: [1, 'release'],
    reason: 'unavailable'
  });
  assert.deepEqual(run([...start, ...Array(15).fill(paused)]), {
    calls: [1, 'release', 0],
    reason: 'play-unconfirmed'
  });
});

test('Spotify can rotate the item id repeatedly but a different recording never resumes', () => {
  const identity = runInNewContext(script + '\nplaybackItem', {
    ObjC: { unwrap: (x: unknown) => x }
  });
  const spotify = (id: string, state: number, title = 'Rain', artist = 'Cloud', duration = 234) => {
    const item = identity('com.spotify.client', {
      identifier: id,
      metadata: { isNil: () => false, title, trackArtistName: artist, duration }
    });
    return { session: 'spotify', item, state, stable: true };
  };
  const start = [spotify('a', 1), spotify('b', 1), spotify('c', 2), spotify('d', 2)];
  assert.deepEqual(run([...start, spotify('e', 2), spotify('f', 1)]), {
    calls: [1, 'release', 0],
    reason: 'resumed'
  });
  for (const changed of [
    spotify('g', 2, 'Other'),
    spotify('g', 2, 'Rain', 'Another'),
    spotify('g', 2, 'Rain', 'Cloud', 235)
  ]) {
    assert.deepEqual(commands([...start, changed]), [1, 'release']);
    assert.deepEqual(commands([...start.slice(0, 2), changed, changed, changed]), [1]);
  }
  assert.equal(identity('com.spotify.client', { identifier: 'a' }), null);
  assert.equal(identity('com.other', { identifier: 'a' }), 'a');
});

test('a paused browser leaves pause and resume pinned to a playing Spotify process', () => {
  const choose = runInNewContext(script + '\nchoosePlayer');
  const calls: (string | number)[] = [];
  let active = false;
  let item = 'track';
  let state = 1;
  let switched = false;
  const browser = {
    snapshot: () => (active ? playing : paused),
    playing: () => active,
    held: () => true,
    wait: () => {
      calls.push('release');
      if (switched) active = true;
    },
    delay: () => {},
    send: () => assert.fail('never touch the browser')
  };
  const spotify = () => ({
    snapshot: () => ({ session: 12, stable: true, item, state }),
    send: (cmd: number) => {
      calls.push(cmd);
      state = cmd === 1 ? 2 : 1;
      return true;
    }
  });
  assert.equal(during(choose(browser, spotify)), 'resumed');
  assert.deepEqual(calls.splice(0), [1, 'release', 0]);
  state = 2;
  during(choose(browser, spotify));
  assert.deepEqual(calls, []);
  state = 1;
  during(
    choose(
      {
        ...browser,
        wait: () => {
          item = 'other';
        }
      },
      spotify
    )
  );
  assert.deepEqual(calls.splice(0), [1]);
  state = 1;
  switched = true;
  during(choose(browser, spotify));
  assert.deepEqual(calls.splice(0), [1, 'release']);
  assert.equal(
    choose(browser, () => assert.fail('active browser wins')),
    browser
  );
  assert.equal(choose({ ...browser, snapshot: () => null }, spotify), null);
  active = false;
  assert.equal(
    choose({ ...browser, snapshot: () => ({ ...paused, spotify: true }) }, () =>
      assert.fail('paused Spotify stays paused')
    ),
    null
  );
  assert.equal(
    choose(browser, () => null),
    null
  );
});
