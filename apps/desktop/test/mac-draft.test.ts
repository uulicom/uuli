import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createDraft,
  currentBuild,
  uploadAsset,
  generateNotes,
  assetsFor,
  buildNotes,
  patchDraft,
  refreshAssets,
  releasePlan
} from '../scripts/mac-draft.mjs';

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
    base + '.models.json',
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
    assetsFor([...assets.slice(0, 4), base + '-other.app.tar.gz.sig', 'latest.json'], '0.0.2')
  );
});

test('an untagged installer is recovered by version and generated notes only', () => {
  const draft = {
    id: 42,
    tag_name: 'untagged-abc123',
    draft: true,
    name: 'Uuli 0.0.1',
    body: buildNotes('For review', 'Build one')
  };
  const unrelated = [
    { ...draft, name: 'Uuli 0.0.2' },
    { ...draft, tag_name: 'beta' },
    { ...draft, draft: false },
    { ...draft, body: 'Unrelated notes' }
  ];
  assert.equal(releasePlan(unrelated).draft, undefined);
  assert.equal(releasePlan([...unrelated, draft]).draft, draft);
  const duplicate = { ...draft, id: 43 };
  assert.throws(() => releasePlan([draft, duplicate]), /Multiple untagged/);
  const tagged = { ...draft, tag_name: 'v0.0.1' };
  assert.equal(releasePlan([draft, tagged, duplicate]).draft, tagged);
  assert.equal(releasePlan([draft, { ...tagged, draft: false }]).draft, undefined);
});

test('every refresh keeps the proposed tag and verifies the same draft before cleanup', () => {
  const draft = { id: 42, draft: true, tag_name: 'v0.0.1', target_commitish: 'next' };
  const notes = buildNotes('Keep this', 'Updated');
  patchDraft(draft, draft.tag_name, 'next', notes, (...args: string[]) => {
    assert.equal(args[1], 'PATCH');
    assert.match(args[2], /\/releases\/42$/);
    assert.ok(args.includes('tag_name=v0.0.1'));
    assert.ok(args.includes('target_commitish=next'));
    assert.ok(args.includes('body=' + notes));
    return draft;
  });
  for (const change of [
    { tag_name: 'untagged-abc123' },
    { draft: false },
    { id: 43 },
    { target_commitish: 'old' }
  ]) {
    assert.throws(
      () => patchDraft(draft, draft.tag_name, 'next', notes, () => ({ ...draft, ...change })),
      /expected installer draft/
    );
  }
});

test('automation creates drafts only and refuses to edit published releases', () => {
  createDraft('v0.0.3', 'sha', '0.0.3', 'notes', (args: string[]) => {
    assert.deepEqual(args.slice(0, 3), ['release', 'create', 'v0.0.3']);
    assert.ok(args.includes('--draft'));
    assert.ok(!args.includes('--latest'));
    return '';
  });
  assert.throws(
    () => patchDraft({ draft: false }, 'v0.0.2', 'sha', 'notes', () => assert.fail()),
    /Only drafts/
  );
});

test('retry an incomplete release notes preview without retrying release writes', async () => {
  const calls: string[][] = [];
  const waits: number[] = [];
  const notes = await generateNotes(
    'v0.0.6',
    'sha',
    'v0.0.5',
    (...args: string[]) => {
      calls.push(args);
      if (calls.length === 1)
        throw Object.assign(new Error('gh failed'), { stderr: 'unexpected end of JSON input' });
      if (calls.length === 2) return {};
      return { body: 'Installer notes' };
    },
    async (ms: number) => {
      waits.push(ms);
    }
  );
  assert.equal(notes, 'Installer notes');
  assert.deepEqual(waits, [2000, 4000]);
  assert.equal(calls.length, 3);
  for (const args of calls) {
    assert.deepEqual(args, calls[0]);
    assert.match(args[2], /releases\/generate-notes$/);
    for (const field of ['tag_name=v0.0.6', 'target_commitish=sha', 'previous_tag_name=v0.0.5'])
      assert.ok(args.includes(field));
  }
});

test('stop on permanent errors and fail closed after three malformed previews', async () => {
  for (const [message, count] of [
    ['HTTP 403', 1],
    ['HTTP 503', 3],
    ['Unexpected end of JSON input', 3]
  ] as const) {
    let attempts = 0;
    await assert.rejects(
      generateNotes(
        'v0.0.1',
        'sha',
        undefined,
        (...args: string[]) => {
          attempts++;
          assert.ok(!args.some((a) => a.startsWith('previous_tag_name=')));
          throw new Error(message);
        },
        async () => {}
      ),
      new RegExp(message)
    );
    assert.equal(attempts, count);
  }
});

test('refresh up to three assets at once, reuse successful uploads and write the feed last', async () => {
  const done = ['existing'];
  const assets = ['dmg', 'existing', 'archive', 'windows', 'linux', 'latest.json'];
  const draft = () => ({ assets: done.map((name) => ({ name, state: 'uploaded' })) });
  let active = 0,
    peak = 0;
  assert.equal(
    await refreshAssets(assets, draft, async (file: string) => {
      if (file === 'latest.json') assert.equal(active, 0);
      peak = Math.max(++active, peak);
      await new Promise((resolve) => setImmediate(resolve));
      done.push(file);
      active--;
    }),
    true
  );
  assert.equal(peak, 3);
  assert.equal(done.at(-1), 'latest.json');
  assert.deepEqual(done.sort(), [...assets].sort());
});

test('failed uploads drain before returning and never replace the feed', async () => {
  const calls: string[] = [];
  await assert.rejects(
    refreshAssets(
      ['a', 'b', 'c', 'd', 'latest.json'],
      () => ({ assets: [] }),
      async (file: string) => {
        if (file === 'b') throw Error('upload failed');
        await new Promise((resolve) => setImmediate(resolve));
        calls.push(file);
      }
    ),
    /upload failed/
  );
  assert.deepEqual(calls, ['a', 'c']);
});

test('stop before changing the feed on publication or missing uploads', async () => {
  const calls: string[] = [];
  const upload = async (file: string) => {
    calls.push(file);
  };
  const assets = ['a', 'latest.json'];
  assert.equal(
    await refreshAssets(assets, () => (calls.length ? null : { assets: [] }), upload),
    false
  );
  await assert.rejects(
    refreshAssets(assets, () => ({ assets: [] }), upload),
    /did not confirm/
  );
  assert.deepEqual(calls, ['a', 'a']);
});

test('only current builds or changes ignored by the installer trigger can refresh the draft', () => {
  const sha = 'a'.repeat(40);
  const current = (files: { filename: string; previous_filename?: string }[], status = 'ahead') =>
    currentBuild(sha, () => ({ sha: 'b'.repeat(40), status, files }));
  assert.equal(
    currentBuild(sha, () => ({ sha })),
    true
  );
  assert.equal(
    current([
      { filename: 'README.md' },
      { filename: 'docs/start.md' },
      { filename: 'docs/a/b.md' },
      { filename: 'docs/uuli-readme-header.jpg' }
    ]),
    true
  );
  assert.equal(current([{ filename: 'apps/core/file.ts' }]), false);
  assert.equal(current([{ filename: 'docs/file.md', previous_filename: 'apps/file.ts' }]), false);
  assert.equal(current([], 'diverged'), false);
  assert.equal(current(Array(300).fill({ filename: 'docs/file.md' })), false);
  assert.throws(() => currentBuild('', () => assert.fail()), /commit/);
});

test('an interrupted package upload resumes only if the same draft still needs it', async () => {
  const file = 'desktop.rpm';
  const done = { name: file, state: 'uploaded', digest: 'sha256:expected' };
  const timeout = Object.assign(new Error('stalled'), { killed: true });
  for (const outcome of ['received', 'missing', 'starter', 'published', 'stalled', 'denied']) {
    let draft: { assets: object[] } | null = { assets: [] };
    const calls: boolean[] = [];
    const attempt = uploadAsset(
      file,
      done.digest,
      () => draft,
      async (name: string, replace: boolean) => {
        assert.equal(name, file);
        calls.push(replace);
        if (outcome === 'denied') throw Error('HTTP 403');
        if (outcome === 'stalled') throw timeout;
        if (calls.length === 1) {
          if (outcome === 'received') draft = { assets: [done] };
          if (outcome === 'published') draft = null;
          if (outcome === 'starter') draft = { assets: [{ name: file, state: 'starter' }] };
          throw timeout;
        }
        draft = { assets: [done] };
      },
      async () => {}
    );
    if (outcome === 'stalled' || outcome === 'denied') await assert.rejects(attempt, /stalled|403/);
    else await attempt;
    assert.deepEqual(
      calls,
      outcome === 'stalled'
        ? [false, false, false]
        : outcome === 'starter'
          ? [false, true]
          : outcome === 'missing'
            ? [false, false]
            : [false],
      outcome
    );
  }
});

test('reject an unexpected package digest, verify the replacement feed and reuse matching uploads', async () => {
  const asset = { name: 'desktop.deb', state: 'uploaded', digest: 'sha256:wrong' };
  const draft = () => ({ assets: [asset] });
  await assert.rejects(
    uploadAsset(asset.name, 'sha256:expected', draft, () => assert.fail()),
    /Conflicting/
  );
  const calls: string[] = [];
  const send = async (name: string, replace: boolean) => {
    assert.ok(replace);
    calls.push(name);
  };
  asset.name = 'latest.json';
  await assert.rejects(uploadAsset(asset.name, 'sha256:expected', draft, send), /confirm SHA-256/);
  asset.digest = 'sha256:expected';
  await uploadAsset(asset.name, asset.digest, draft, send);
  assert.deepEqual(calls, ['latest.json']);
});

test('a completed upload with different bytes cannot advance the feed', async () => {
  const files = ['package', 'latest.json'];
  const digests = new Map([['package', 'sha256:expected']]);
  const calls: string[] = [];
  await assert.rejects(
    refreshAssets(
      files,
      () => ({ assets: [{ name: 'package', state: 'uploaded', digest: 'sha256:wrong' }] }),
      async (name: string) => {
        calls.push(name);
      },
      digests
    ),
    /did not confirm/
  );
  assert.deepEqual(calls, ['package']);
});

test('alpha drafts follow the next stable patch and advance only after publication', () => {
  const stable = { tag_name: 'v0.0.24', draft: false };
  const pending = { tag_name: 'v0.0.25', draft: true };
  const releases = [stable, pending];
  const first = releasePlan(releases, 'alpha');
  assert.equal(first.version, '0.0.25-alpha.1');
  const args: string[] = [];
  createDraft(first.tag, 'abc', first.version, 'Notes', (a: string[]) => args.push(...a));
  assert.ok(args.includes('--draft') && args.includes('--prerelease'));
  const draft = { tag_name: first.tag, draft: true, prerelease: true };
  releases.push(draft);
  assert.equal(releasePlan(releases, 'alpha').draft, draft);
  draft.draft = false;
  assert.equal(releasePlan(releases, 'alpha').version, '0.0.25-alpha.2');
  assert.equal(releasePlan(releases).draft, pending);
  assert.equal(releasePlan(releases).previous, stable);
  pending.draft = false;
  assert.equal(releasePlan(releases, 'alpha').version, '0.0.26-alpha.1');
});
