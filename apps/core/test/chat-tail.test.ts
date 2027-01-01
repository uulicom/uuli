import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tailPosition } from '../src/lib/chats/follow-tail.ts';

function viewport() {
  let y = 0;
  return {
    clientHeight: 400,
    clientWidth: 800,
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

test('sending from earlier history brings the new turn into view and lets the reader scroll back again', () => {
  const v = viewport();
  const tail = tailPosition(v);
  tail.resize();
  v.scrollTop = 84;
  tail.scroll();
  v.scrollHeight += 150;
  tail.resize();
  assert.equal(v.scrollTop, 84);
  tail.resume();
  assert.equal(v.scrollTop, 750);
  v.scrollHeight += 170;
  tail.resize();
  assert.equal(v.scrollTop, 920);
  v.scrollTop = 205;
  tail.scroll();
  v.scrollHeight += 200;
  tail.resize();
  assert.equal(v.scrollTop, 205);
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

test('a transient clamp during card replacement or composer measurement preserves the pin', () => {
  const v = viewport();
  const t = tailPosition(v);
  t.resize();
  v.scrollTop = 100; // Temporary bottom with the old card gone.
  t.scroll(true);
  t.resize(true);
  assert.equal(v.scrollTop, 600);
  v.scrollTop = 520;
  v.scrollHeight += 150;
  t.resize(true);
  assert.equal(v.scrollTop, 750);
  v.scrollHeight += 100;
  t.resize();
  assert.equal(v.scrollTop, 850);
});

test('an intentional jump during layout stays put until a return to the painted bottom', () => {
  const v = viewport();
  const t = tailPosition(v);
  t.resize();
  v.scrollTop = 243;
  t.scroll();
  v.scrollHeight += 90;
  t.resize(true);
  assert.equal(v.scrollTop, 243);
  v.scrollTop = 600; // Wheel reached the displayed end just as the next update arrived.
  t.scroll(true);
  v.scrollTop = 331; // Intermediate clamp while swapping in another card.
  v.scrollHeight += 90;
  t.resize(true);
  assert.equal(v.scrollTop, 780);
});

test('scrolling partway down after streaming stops does not jump to the end', () => {
  const v = viewport();
  const t = tailPosition(v);
  t.resize();
  v.scrollTop = 200;
  t.scroll();
  v.scrollHeight += 300;
  t.resize(true);
  v.scrollTop = 600;
  t.scroll();
  t.resize(true);
  assert.equal(v.scrollTop, 600);
});

test('a stream waits for the preview to move and respects scrolling away during that handoff', async () => {
  const v = viewport();
  const t = tailPosition(v, () => Promise.resolve(true));
  t.resize();
  assert.equal(v.scrollTop, 0);
  await Promise.resolve();
  assert.equal(v.scrollTop, 600);
  v.scrollHeight += 50;
  t.resize();
  v.scrollTop = 202;
  await Promise.resolve();
  assert.equal(v.scrollTop, 202);
  t.destroy();
});

test('a pending scroll is cancelled when leaving the chat', async () => {
  const v = viewport();
  const t = tailPosition(v, () => Promise.resolve(true));
  t.resize();
  t.destroy();
  await Promise.resolve();
  assert.equal(v.scrollTop, 0);
});

test('a grid resize can reset the scroll before the resize observer runs', () => {
  const v = viewport();
  const tail = tailPosition(v);
  tail.resize();
  v.clientWidth = 360;
  v.scrollHeight = 1800;
  v.scrollTop = 0;
  tail.scroll();
  tail.resize(true);
  assert.equal(v.scrollTop, 1400);

  v.scrollTop = 0;
  tail.scroll();
  v.clientHeight = 300;
  tail.resize(true);
  assert.equal(v.scrollTop, 0);
});

test('showing a hidden tile at the same size keeps it following', () => {
  const v = viewport();
  const tail = tailPosition(v);
  tail.resize();
  v.clientHeight = 0;
  tail.resize(true);
  v.clientHeight = 400;
  v.scrollTop = 0;
  tail.scroll();
  tail.resize(true);
  assert.equal(v.scrollTop, 600);
});

test('an explicit move to the top during a grid resize takes priority', () => {
  const v = viewport();
  const tail = tailPosition(v);
  tail.resize();
  v.clientWidth = 360;
  v.scrollTop = 0;
  tail.scroll(false);
  tail.resize(true);
  assert.equal(v.scrollTop, 0);
});
