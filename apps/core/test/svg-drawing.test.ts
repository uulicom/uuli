import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validSvg } from '../src/lib/server/live/svg.ts';

test('check the entire generated SVG, including after its closing tag', () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"><path/></svg>';
  assert.ok(validSvg(Buffer.from(svg)));
  for (const bad of [svg + '\n/*END_Y=964', svg + svg, '<svg/>', '<svg>', '<!DOCTYPE svg>' + svg])
    assert.ok(!validSvg(bad));
});
