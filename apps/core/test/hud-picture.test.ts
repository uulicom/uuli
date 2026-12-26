import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PNG } from 'pngjs';
import { readWindow, screenLines, windowPng } from '../src/lib/server/screen/hud-picture.ts';

test('group words for the privacy gate and reject detached or out-of-bounds words', () => {
  const header = '4\t1\t1\t1\t1\t0\t5\t10\t45\t12\t-1\t';
  const one = '5\t1\t1\t1\t1\t1\t5\t10\t10\t12\t96\tExample';
  const two = '5\t1\t1\t1\t1\t2\t20\t10\t30\t12\t88\tname';
  assert.deepEqual(screenLines([header, one, two].join('\n'), 60, 30), [
    { text: 'Example name', box: { x: 5, y: 10, width: 45, height: 12 } }
  ]);
  assert.throws(() => screenLines(one, 60, 30));
  assert.throws(() => screenLines(header, 30, 30));
});
test('privacy masks include every word even when OCR underestimates the line', () => {
  const header = '4\t1\t1\t1\t1\t0\t12\t12\t32\t10\t-1\t';
  const one = '5\t1\t1\t1\t1\t1\t4\t5\t16\t15\t96\tExample';
  const two = '5\t1\t1\t1\t1\t2\t24\t11\t33\t17\t88\tname';
  const rows = [header, one, two].join('\n');
  const [line] = screenLines(rows, 64, 32);
  assert.deepEqual(line, { text: 'Example name', box: { x: 4, y: 5, width: 53, height: 23 } });
  const image = PNG.sync.read(windowPng(Buffer.alloc(64 * 32 * 4, 255), 64, 32, [], [line.box]));
  for (const [x, y] of [
    [4, 5],
    [56, 27]
  ])
    assert.equal(image.data.readUInt32BE((y * 64 + x) * 4), 255);
  assert.throws(() => screenLines(rows, 56, 32));
  assert.throws(() => screenLines(rows, 64, 27));
  assert.throws(() => screenLines(header, 64, 32));
});

test('opaque privacy masks cover ink and source pixels, with a four pixel margin', () => {
  const pixels = Buffer.alloc(64 * 64 * 4, 255);
  const result = PNG.sync.read(
    windowPng(
      pixels,
      64,
      64,
      [
        [
          [0, 32],
          [63, 32]
        ]
      ],
      [{ x: 14, y: 30, width: 12, height: 12 }]
    )
  );
  const pixel = (x: number, y: number) => result.data.readUInt32BE((64 * y + x) * 4);
  assert.equal(pixel(10, 32), 255);
  assert.equal(pixel(29, 32), 255);
  assert.equal(pixel(35, 32), 0xff175cff);
  assert.equal(pixel(35, 40), 0xffffffff);
  assert.throws(() => windowPng(pixels, 1, 1));
  assert.throws(() => windowPng(pixels, 2048, 2));
});
test('local recognition can read a bounded blank window without downloading models', async () => {
  assert.deepEqual(
    await readWindow(windowPng(Buffer.alloc(160 * 120 * 4, 255), 160, 120), 160, 120),
    []
  );
});

test('answer marks for equal-sized windows are translated only into their own window', async () => {
  const { forWindow } = await import('../src/routes/hud/ink.ts');
  const { annotations } = await import('../src/lib/screen/annotations.ts');
  const size = { width: 800, height: 500 };
  const shots = Array.from({ length: 6 }, (_, index) => ({
    kind: 'window' as const,
    origin: { x: index * 2048, y: 0 },
    size,
    pixels: size
  }));
  const marks = annotations(
    [
      {
        kind: 'arrow',
        picture: 6,
        points: [
          { x: 500, y: 250 },
          { x: 750, y: 750 }
        ],
        color: 'gold',
        weight: 4,
        label: 'count'
      }
    ],
    shots
  );
  assert.equal(marks.length, 1);
  for (let i = 0; i < 5; i++) assert.deepEqual(forWindow(marks, i), []);
  const [arrow] = forWindow(marks, 5);
  assert.deepEqual(arrow.bounds, [0, 0, 800, 500]);
  assert.deepEqual(arrow.points, [
    { x: 400, y: 125 },
    { x: 600, y: 375 }
  ]);
  assert.equal(marks[0].bounds[0], 10240);
});
