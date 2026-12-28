import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DesktopUpdates } from '../src/lib/server/updates.ts';

const hour = 3600000;
const evening = new Date(2026, 11, 12, 20).getTime();
const two = new Date(2026, 11, 13, 2).getTime();
const version = '0.0.2';
const ready = () => {
  const app = new DesktopUpdates('0.0.1');
  assert.deepEqual(app.report('idle', null, false, evening), { check: true });
  assert.deepEqual(app.report('downloading', version, false, evening), {});
  assert.deepEqual(app.report('ready', version, false, evening), {});
  return app;
};

test('a release checks at startup and an hour later, even after failure', () => {
  const app = new DesktopUpdates('0.0.1');
  assert.deepEqual(app.report('idle', null, false, evening), { check: true });
  assert.deepEqual(app.report('failed', null, false, evening + 1), {});
  assert.deepEqual(app.report('failed', null, false, evening + hour - 1), {});
  assert.equal(app.view.checkedAt, evening + 1);
  assert.deepEqual(app.report('failed', null, false, evening + hour), { check: true });
  assert.deepEqual(app.report('current', null, false, evening + hour + 1), {});
  assert.equal(app.view.phase, 'current');
});

test('manual checks work with automatic checks off, but never in Dev', () => {
  const app = new DesktopUpdates('0.0.1', { auto: false, hour: 3 });
  assert.deepEqual(app.report('idle', null, false), {});
  assert.ok(app.choose('check', null));
  assert.deepEqual(app.report('idle', null, false), { check: true });
  assert.deepEqual(app.report('ready', version, false), {});
  const dev = new DesktopUpdates('');
  assert.equal(dev.choose('check', null), false);
  assert.deepEqual(dev.report('idle', null, false), {});
});

test('Cancel restart clears consent and keeps checking for newer releases', () => {
  const app = ready();
  assert.equal(app.choose('now', '0.0.3'), false);
  assert.ok(app.choose('now', version));
  assert.deepEqual(app.report('ready', version, true), {});
  assert.deepEqual(app.report('ready', version, false), { install: version });
  assert.ok(app.choose('later', version));
  assert.deepEqual(app.report('confirm', version, false), {});
  assert.deepEqual(app.report('ready', version, false, evening + 1), {});
  assert.deepEqual(app.report('ready', version, false, evening + hour), { check: true });
  assert.deepEqual(app.report('ready', version, false, evening + hour + 1), {});
  assert.equal(app.view.phase, 'ready');
  assert.equal(app.view.now, false);
  assert.deepEqual(app.report('confirm', version, false), {});
});

test('consent cannot transfer to a different version or launch', () => {
  const app = ready();
  app.choose('now', version);
  assert.deepEqual(app.report('confirm', '0.0.3', false), {});
  assert.deepEqual(app.report('ready', '0.0.3', false, evening), {});
  assert.deepEqual(app.report('confirm', '0.0.3', false), {});
  const restarted = new DesktopUpdates('0.0.1');
  assert.deepEqual(restarted.report('ready', version, false), {});
  assert.deepEqual(restarted.report('confirm', version, false), {});
});

test('tonight needs an idle app at both handshakes and expires after two hours', () => {
  const app = ready();
  app.choose('tonight', version, evening);
  assert.equal(app.view.scheduled, two);
  assert.deepEqual(app.report('ready', version, false, two - 1), {});
  assert.deepEqual(app.report('ready', version, true, two), {});
  assert.deepEqual(app.report('ready', version, false, two + 1), { install: version });
  assert.deepEqual(app.report('confirm', version, true, two + 2), {});
  assert.deepEqual(app.report('ready', version, false, two + 2 * hour), {});
  assert.equal(app.view.scheduled, null);
  app.view.hour = 5;
  app.choose('tonight', version, two + 2 * hour);
  assert.equal(app.view.scheduled, two + 3 * hour);
  assert.deepEqual(app.report('ready', version, false, two + 3 * hour), { install: version });
  assert.deepEqual(app.report('confirm', version, false, two + 3 * hour), { install: version });
  assert.equal(app.view.phase, 'installing');
  assert.equal(app.choose('later', version), false);
});

test('hourly checks only offer an update. Download and install need separate exact choices', () => {
  const app = new DesktopUpdates('0.0.1');
  assert.deepEqual(app.report('idle', null, false, evening), { check: true });
  assert.deepEqual(app.report('available', version, false, evening + 1), {});
  assert.equal(app.choose('now', version), false);
  assert.equal(app.choose('download', '0.0.3'), false);
  assert.deepEqual(app.report('available', version, false, evening + hour - 1), {});
  assert.deepEqual(app.report('available', version, false, evening + hour), { check: true });
  app.report('available', version, false, evening + hour + 1);
  assert.ok(app.choose('download', version));
  assert.equal(app.choose('download', version), false);
  assert.deepEqual(app.report('available', version, false, evening + hour + 2), {
    download: version
  });
  assert.deepEqual(app.report('downloading', version, false, evening + hour + 3), {});
  assert.deepEqual(app.report('ready', version, false, evening + hour + 4), {});
  assert.deepEqual(app.report('confirm', version, false, evening + hour + 5), {});
  assert.equal(app.view.now, false);
  assert.ok(app.choose('now', version));
  assert.deepEqual(app.report('ready', version, true, evening + hour + 6), {});
  assert.deepEqual(app.report('ready', version, false, evening + hour + 7), { install: version });
  assert.deepEqual(app.report('confirm', version, false, evening + hour + 8), { install: version });
});

test('a stale offer cannot download a replacement or bypass the automatic check preference', () => {
  const app = new DesktopUpdates('0.0.1', { auto: false, hour: 2 });
  app.choose('check', null);
  app.report('idle', null, false, evening);
  app.report('available', version, false, evening);
  assert.ok(app.choose('download', version));
  assert.deepEqual(app.report('available', '0.0.3', false, evening + 2 * hour), {});
  assert.equal(app.view.phase, 'available');
  assert.equal(app.view.version, '0.0.3');
});

test('a download left in Settings checks again without a banner dismissal', () => {
  const app = ready();
  assert.deepEqual(app.report('ready', version, false, evening + hour - 1), {});
  assert.deepEqual(app.report('ready', version, false, evening + hour), { check: true });
  assert.deepEqual(app.report('ready', '0.0.3', false, evening + hour + 1), {});
  assert.equal(app.view.version, '0.0.3');
  assert.equal(app.view.now, false);
});

test('download status follows the transfer and clears on failure, retry and readiness', () => {
  const app = new DesktopUpdates('0.0.1');
  app.report('idle', null, false, evening);
  const progress = { percent: 64, detail: '128.0 MB of 200.0 MB · 8.4 MB/s', note: '' };
  assert.deepEqual(app.report('downloading', version, false, evening, { progress }), {});
  assert.deepEqual(app.view.progress, progress);
  assert.equal(app.choose('now', version), false);
  const unknown = { percent: null, detail: '130.0 MB', note: 'No data for 10+ seconds.' };
  app.report('downloading', version, false, evening, { progress: unknown });
  assert.deepEqual(app.view.progress, unknown);
  app.report('failed', null, false, evening, { failure: 'Could not save.' });
  assert.equal(app.view.progress, undefined);
  assert.equal(app.view.failure, 'Could not save.');
  assert.ok(app.choose('check', null, evening));
  assert.equal(app.view.failure, undefined);
  assert.deepEqual(app.report('failed', null, false, evening, { failure: 'Could not save.' }), {
    check: true
  });
  assert.equal(app.view.failure, undefined);
  app.report('downloading', version, false, evening, { progress });
  assert.deepEqual(app.report('ready', version, false, evening), {});
  assert.equal(app.view.progress, undefined);
  assert.equal(app.view.phase, 'ready');
});

test('Linux keeps system approval interactive and still requires an idle app', () => {
  const app = new DesktopUpdates('0.0.1', { auto: false, hour: 2 }, true);
  assert.deepEqual(app.report('idle', null, false), {});
  assert.equal(app.choose('check', null), true);
  assert.deepEqual(app.report('idle', null, false), { check: true });
  app.report('ready', version, false);
  assert.equal(app.choose('tonight', version), false);
  assert.equal(app.view.scheduled, null);
  assert.equal(app.choose('now', version), true);
  assert.deepEqual(app.report('ready', version, true), {});
  assert.deepEqual(app.report('ready', version, false), { install: version });
  assert.deepEqual(app.report('confirm', version, false), { install: version });
});
