import test from 'node:test';
import assert from 'node:assert/strict';
import { splitInk } from './geometry.js';
const back = { x: 0, y: 0, width: 300, height: 200 };
const front = { x: 100, y: 0, width: 50, height: 120 };
test('sparse line crosses foreground without leaking its ink to the back window', () => {
  const hits = splitInk(
    [front, back],
    [
      [
        [5, 20],
        [250, 20]
      ]
    ]
  );
  assert.deepEqual(hits.get(back), [
    [
      [5, 20],
      [100, 20]
    ],
    [
      [150, 20],
      [250, 20]
    ]
  ]);
  assert.deepEqual(hits.get(front), [
    [
      [100, 20],
      [150, 20]
    ]
  ]);
});
test('dots select the frontmost window once', () => {
  const hits = splitInk([front, back], [[[100, 20]], [[112, 12]]]);
  assert.equal(hits.size, 1);
  assert.deepEqual(hits.get(front), [[[100, 20]], [[112, 12]]]);
});
test('reject the entire group on protected windows or more than six windows', () => {
  assert.throws(() =>
    splitInk(
      [{ ...front, blocked: true }, back],
      [
        [
          [5, 10],
          [250, 10]
        ]
      ]
    )
  );
  const windows = Array.from({ length: 7 }, (_, i) => ({ ...front, x: i * 50 }));
  assert.equal(
    splitInk(windows, [
      [
        [0, 10],
        [298, 10]
      ]
    ]).size,
    6
  );
  assert.throws(() =>
    splitInk(windows, [
      [
        [0, 10],
        [304, 10]
      ]
    ])
  );
  assert.throws(() => splitInk(windows, [[[0, 500]]]));
});

import { foreground, unchangedFront, replayStack, stackChanged } from './geometry.js';

test('only actual foreground can be reserved, and only it or the calling HUD can be focused at submit', () => {
  const original = { actor: 1, identity: 'editor', owner: 100 };
  const hud = { actor: 2, identity: 'hud', owner: 200, blocked: true, hud: true };
  const other = { actor: 3, identity: 'browser', owner: 300 };
  const windows = [hud, other, original];
  assert.equal(foreground(windows, 1), original);
  assert.throws(() => foreground(windows, 2));
  assert.throws(() => foreground(windows, null));
  assert.equal(unchangedFront(original, windows, 2, 200), original);
  assert.equal(unchangedFront(original, windows, 1, 200), original);
  assert.throws(() => unchangedFront(original, windows, 3, 200));
  assert.throws(() => unchangedFront(original, windows, 2, 100));
  assert.throws(() => unchangedFront(original, [{ ...hud, hud: false }, original], 2, 200));
  assert.throws(() => unchangedFront(original, [{ ...original, identity: 'moved' }, hud], 2, 200));
  assert.throws(() => unchangedFront(original, [{ ...original, actor: 4 }, hud], 2, 200));
  assert.throws(() => unchangedFront(original, [{ ...original, blocked: true }, hud], 2, 200));
});

test('a Firefox answer survives unrelated window changes while clipping against the current stack', () => {
  const firefox = { actor: 1, identity: 'Firefox gallery' };
  const tooltip = { actor: 2, identity: 'tooltip', blocked: true };
  const hud = { actor: 3, identity: 'HUD', blocked: true };
  const selected = new Map([['picture', { target: firefox }]]);
  const capture = [hud, tooltip, firefox];
  const popover = { actor: 4, identity: 'notification', blocked: true };
  const current = [popover, hud, { ...firefox }];
  assert.ok(stackChanged(capture, current));
  const replay = replayStack(selected, current);
  assert.equal(replay[0], popover);
  assert.equal(replay[1], hud);
  // paintAnswer stops clipping on exact reference equality.
  assert.equal(replay[2], firefox);
  assert.equal(stackChanged(replay, current), false);
  assert.ok(stackChanged(replay, [hud, firefox]));
  assert.ok(stackChanged(replay, [popover, { ...hud, identity: 'resized' }, firefox]));
});

test('one missing, moved, replaced or protected target invalidates a multi-window replay', () => {
  const browser = { actor: 1, identity: 'Firefox gallery' };
  const editor = { actor: 2, identity: 'Editor' };
  const targets = new Map([
    ['a', { target: browser }],
    ['b', { target: editor }]
  ]);
  assert.equal(replayStack(targets, [{ ...editor }, { ...browser }])[0], editor);
  assert.throws(() => replayStack(targets, [editor]));
  for (const change of [{ identity: 'different tab' }, { actor: 3 }, { blocked: true }])
    assert.throws(() => replayStack(targets, [editor, { ...browser, ...change }]));
});

import { monitorTiles } from './geometry.js';
test('monitor fallback includes only visible app pixels on the chosen display', () => {
  const display = { x: -200, y: 0, width: 200, height: 100 };
  const browser = { x: -300, y: -40, width: 600, height: 200 };
  const panel = { x: -180, y: 20, width: 70, height: 40 };
  const password = { x: -160, y: 5, width: 100, height: 50, blocked: true };
  const hidden = { ...browser };
  const windows = [{ ...display, x: 0 }, password, panel, browser, hidden];
  const tiles = monitorTiles(display, windows);
  assert.deepEqual([...tiles.keys()], [panel, browser]);
  for (let x = -200; x < 0; x++)
    for (let y = 0; y < 100; y++) {
      const contains = (r) => x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height;
      const w = windows.find(contains);
      assert.deepEqual(
        [...tiles].flatMap(([app, rs]) => rs.filter(contains).map(() => app)),
        w.blocked ? [] : [w]
      );
    }
  assert.throws(() => monitorTiles(display, [{ ...display, blocked: true }, browser]));
});
