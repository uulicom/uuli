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
