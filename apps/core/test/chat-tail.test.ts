import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tailPosition } from '../src/lib/chats/follow-tail.ts';

function viewport() {
  let y = 0;
  return {
    clientHeight: 400,
    scrollHeight: 1000,
    get scrollTop() {
      return Math.min(y, this.scrollHeight - this.clientHeight);
    },
    set scrollTop(value: number) {
      y = Math.min(value, this.scrollHeight - this.clientHeight);
    }
  };
}

test('follow a send, a delayed composer resize, rapid updates and a shorter final answer', () => {
  const v = viewport();
  const t = tailPosition(v);
  t.resize();
  assert.equal(v.scrollTop, 600);
  v.scrollHeight += 100;
  t.scroll();
  t.resize();
  assert.equal(v.scrollTop, 700);
  v.clientHeight -= 64;
  t.resize();
  assert.equal(v.scrollTop, 764);
  v.scrollHeight += 250;
  t.resize();
  v.scrollHeight -= 300;
  t.resize();
  assert.equal(v.scrollTop, 714);
});

test('keep the reading position until the user returns to the bottom', () => {
  const v = viewport();
  const t = tailPosition(v);
  t.resize();
  v.scrollTop = 321;
  t.scroll();
  v.scrollHeight += 120;
  v.clientHeight += 60;
  t.resize();
  assert.equal(v.scrollTop, 321);
  v.scrollTop = 660;
  t.scroll();
  v.scrollHeight += 100;
  t.resize();
  assert.equal(v.scrollTop, 760);
  v.scrollTop = 540;
  v.scrollHeight += 150;
  t.resize();
  assert.equal(v.scrollTop, 540);
  tailPosition(v).resize();
  assert.equal(v.scrollTop, 910);
});
