import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assetsFor, buildNotes, releasePlan } from '../scripts/mac-draft.mjs';

test('merges reuse one patch draft until its tag is published', () => {
  const releases = [{ tag_name: 'model-weights', draft: false }];
  assert.equal(releasePlan(releases).version, '0.0.1');
  const first = { tag_name: 'v0.0.1', draft: true };
  releases.push(first);
  for (let merge = 0; merge < 5; merge++) {
    assert.equal(releasePlan(releases).draft, first);
    assert.equal(releasePlan(releases).version, '0.0.1');
  }
  first.draft = false;
  assert.equal(releasePlan(releases).version, '0.0.2');
  assert.equal(releasePlan(releases).draft, undefined);
  assert.equal(releasePlan(releases).previous, first);
});

test('versions sort numerically across release series and ignore unrelated tags', () => {
  const releases = ['v0.0.99', 'v1.2.9', 'v1.2.10', 'v1.2.11-rc.1', 'models-2026-12'].map(
    (tag_name) => ({ tag_name, draft: false })
  );
  assert.equal(releasePlan(releases).version, '1.2.11');
});

test('refreshing the installer keeps hand-written release notes above and below it', () => {
  const original = buildNotes('For the test team.', 'First build');
  const edited = original + '\n\nKnown issues';
  const updated = buildNotes(edited, 'Both merged PRs');
  assert.match(updated, /^For the test team\./);
  assert.match(updated, /Known issues$/);
  assert.match(updated, /Both merged PRs/);
  assert.doesNotMatch(updated, /First build/);
  assert.equal(buildNotes(updated, 'Both merged PRs'), updated);
});

test('attach the feed last and never publish a partial draft or mix different builds', () => {
  const base = 'Uuli-0.0.2-macOS-arm64-42-1';
  const assets = [
    base + '.dmg',
    'SHA256SUMS-42-1.txt',
    base + '.app.tar.gz',
    base + '.app.tar.gz.sig',
    'latest.json'
  ];
  assert.deepEqual(assetsFor([...assets].reverse(), '0.0.2'), assets);
  for (const missing of assets)
    assert.throws(() =>
      assetsFor(
        assets.filter((a) => a !== missing),
        '0.0.2'
      )
    );
  assert.throws(() => assetsFor(assets, '0.0.3'));
  assert.throws(() =>
    assetsFor([...assets.slice(0, 3), base + '-other.app.tar.gz.sig', 'latest.json'], '0.0.2')
  );
});
