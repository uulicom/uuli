// Plan the patch from published Mac releases. Drafts never consume a version.
import { draftAssets, managedDesktopAsset } from './desktop-draft.mjs';
import { setTimeout as delay } from 'node:timers/promises';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { createReadStream, appendFileSync, readFileSync, readdirSync } from 'node:fs';

export function releasePlan(releases, channel = 'stable') {
  if (!['alpha', 'stable'].includes(channel)) throw Error('Unknown release channel');
  const published = releases
    .filter((r) => !r.draft && !r.prerelease && /^v\d+\.\d+\.\d+$/.test(r.tag_name))
    .map((release) => ({ release, parts: release.tag_name.slice(1).split('.').map(Number) }))
    .sort((a, b) => b.parts[0] - a.parts[0] || b.parts[1] - a.parts[1] || b.parts[2] - a.parts[2]);
  const latest = published[0];
  const [major, minor, patch] = latest?.parts ?? [0, 0, 0];
  const base = `${major}.${minor}.${patch + 1}`;
  let version = base;
  let previous = latest?.release;
  if (channel === 'alpha') {
    const prefix = 'v' + base + '-alpha.';
    let last = 0;
    for (const r of releases) {
      if (r.draft || !r.tag_name.startsWith(prefix)) continue;
      const n = r.tag_name.slice(prefix.length);
      if (!/^[1-9]\d*$/.test(n)) continue;
      if (!Number.isSafeInteger(Number(n) + 1)) throw Error('Invalid alpha number');
      if (Number(n) > last) {
        last = Number(n);
        previous = r;
      }
    }
    version += '-alpha.' + (last + 1);
  }
  const tag = 'v' + version;
  const tagged = releases.find((r) => r.draft && r.tag_name === tag);
  const recoverable = releases.filter((r) => canRecover(r, version));
  if (!tagged && recoverable.length > 1)
    throw new Error(
      'Multiple untagged installer drafts for ' + version + '. Review them before building.'
    );
  return {
    version,
    tag,
    previous,
    draft: tagged ?? recoverable[0]
  };
}

const start = '<!-- uuli-installer -->';
const end = '<!-- /uuli-installer -->';

// A draft can lose its proposed tag on edit. Only reclaim our generated installer for this patch.
function canRecover(release, version) {
  return (
    release.draft &&
    /^untagged-[a-f0-9]+$/i.test(release.tag_name) &&
    release.name === 'Uuli ' + version &&
    release.body?.includes(start) &&
    release.body.includes(end)
  );
}

export function buildNotes(body, notes) {
  const block = start + '\n' + notes.trim() + '\n' + end;
  const from = body.indexOf(start),
    to = body.indexOf(end, from);
  if (from >= 0 && to >= from) return body.slice(0, from) + block + body.slice(to + end.length);
  return (body.trimEnd() + '\n\n' + block).trim();
}

function gh(args) {
  return execFileSync('gh', args, {
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    timeout: 60_000,
    killSignal: 'SIGKILL'
  }).trim();
}
const api = (...args) => JSON.parse(gh(['api', ...args]));
const repo = process.env.GH_REPO;
const releasesUrl = `repos/${repo}/releases`;
const plan = () =>
  releasePlan(
    api('--paginate', '--slurp', releasesUrl + '?per_page=100').flat(),
    process.env.RELEASE_CHANNEL
  );
const output = (name, value) => appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`);

// latest.json is a stable URL. Upload it only once the archive it names exists.
export function assetsFor(files, version, desktopBuild = '') {
  const dmg = files.find((name) => name.endsWith('.dmg'));
  const checksum = files.find((name) => /^SHA256SUMS-\d+-\d+\.txt$/.test(name));
  if (!dmg?.startsWith('Uuli-' + version + '-macOS-arm64-') || !checksum)
    throw Error('Missing Mac installer or checksum');
  const archive = dmg.slice(0, -4) + '.app.tar.gz';
  const ordered = [
    dmg,
    checksum,
    dmg.slice(0, -4) + '.models.json',
    archive,
    archive + '.sig',
    ...(desktopBuild ? draftAssets(version, desktopBuild) : []),
    'latest.json'
  ];
  if (ordered.some((name) => !files.includes(name)))
    throw Error('Only a complete signed updater can enter the release draft');
  return ordered;
}

// GitHub can replace a draft tag with untagged-* if a PATCH omits tag_name.
export function patchDraft(draft, tag, sha, body, request = api) {
  if (!draft.draft) throw Error('Only drafts may be edited');
  const updated = request(
    '-X',
    'PATCH',
    releasesUrl + '/' + draft.id,
    '-f',
    'tag_name=' + tag,
    '-f',
    'target_commitish=' + sha,
    '-f',
    'body=' + body
  );
  if (
    updated.id !== draft.id ||
    !updated.draft ||
    updated.tag_name !== tag ||
    updated.target_commitish !== sha
  )
    throw new Error('GitHub did not keep the expected installer draft for ' + tag);
}

export function createDraft(tag, sha, version, notes, run = gh) {
  run([
    'release',
    'create',
    tag,
    '--draft',
    ...(version.includes('-alpha.') ? ['--prerelease'] : []),
    '--target',
    sha,
    '--title',
    'Uuli ' + version,
    '--notes',
    buildNotes('', notes)
  ]);
}

// The preview endpoint generates text without editing the draft. Retry here
// before the first upload. Never repeat a release write on an ambiguous result.
export async function generateNotes(tag, sha, previousTag, request = api, wait = delay) {
  const args = [
    '-X',
    'POST',
    releasesUrl + '/generate-notes',
    '-f',
    'tag_name=' + tag,
    '-f',
    'target_commitish=' + sha,
    ...(previousTag ? ['-f', 'previous_tag_name=' + previousTag] : [])
  ];
  for (let attempt = 1; ; attempt++) {
    try {
      const result = request(...args);
      if (typeof result?.body !== 'string') throw new Error('Incomplete release notes response');
      return result.body;
    } catch (error) {
      const message = error.stderr || error.message;
      const transient =
        error instanceof SyntaxError ||
        /unexpected end of JSON|incomplete release notes|HTTP (?:5\d\d|429)|timed out|connection reset|unexpected EOF/i.test(
          message
        );
      if (!transient || attempt >= 3) throw error;
      console.warn('GitHub did not return complete release notes. Retrying.');
      await wait(attempt * 2000);
    }
  }
}

// A documentation-only push does not schedule a replacement installer. Match
// paths-ignore, including the old path on renames. Never trust a truncated diff.
export function currentBuild(sha, request = api) {
  if (!/^[a-f0-9]{40}$/.test(sha)) throw Error('Missing installer commit');
  const main = request(`repos/${repo}/commits/main`).sha;
  if (sha === main) return true;
  const comparison = request(`repos/${repo}/compare/${sha}...${main}`);
  const ignored = (file) =>
    file === 'README.md' || file === 'docs/uuli-readme-header.jpg' || /^docs\/.+\.md$/.test(file);
  const current =
    comparison.status === 'ahead' &&
    comparison.files.length < 300 &&
    comparison.files.every(
      ({ filename, previous_filename }) =>
        ignored(filename) && (!previous_filename || ignored(previous_filename))
    );
  if (!current) console.log('Skipping superseded installer for ' + sha);
  return current;
}

async function digest(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream('dist/' + file)) hash.update(chunk);
  return 'sha256:' + hash.digest('hex');
}

const run = promisify(execFile);
function sendAsset(tag, file, replace) {
  return run('gh', ['release', 'upload', tag, 'dist/' + file, ...(replace ? ['--clobber'] : [])], {
    timeout: 5 * 60_000,
    killSignal: 'SIGKILL'
  });
}

// An upload can finish on GitHub even after the client times out. Reconcile
// against the same draft and digest before deciding whether to send it again.
export async function uploadAsset(file, expected, stillDraft, send, wait = delay) {
  const find = (release) => release.assets.find((asset) => asset.name === file);
  const matches = (asset) => asset?.state === 'uploaded' && asset.digest === expected;
  for (let attempt = 1; attempt <= 3; attempt++) {
    const before = stillDraft();
    if (!before) return;
    const existing = find(before);
    if (matches(existing)) return;
    if (existing && file !== 'latest.json' && existing.state !== 'starter')
      throw Error('Conflicting installer asset: ' + file);
    try {
      await send(file, !!existing);
    } catch (error) {
      const after = stillDraft();
      if (!after || matches(find(after))) return;
      if (
        attempt === 3 ||
        !(
          error.killed ||
          /HTTP (?:5\d\d|429)|timeout|timed out|connection reset|unexpected EOF|broken pipe/i.test(
            error.stderr || error.message
          )
        )
      )
        throw error;
      console.warn('Retrying interrupted upload of ' + file);
      await wait(5000 * attempt);
      continue;
    }
    const after = stillDraft();
    if (after && !matches(find(after))) throw Error('GitHub did not confirm SHA-256 for ' + file);
    return;
  }
}

// Build-specific assets are independent. Recheck the draft before each write,
// drain in-flight uploads on failure, and leave the stable feed for last.
export async function refreshAssets(assets, stillDraft, upload, digests) {
  const files = assets.filter((file) => file !== 'latest.json');
  const uploaded = (current, file) =>
    current.assets.some(
      (asset) =>
        asset.name === file &&
        asset.state === 'uploaded' &&
        (!digests || digests.get(file) === asset.digest)
    );
  let stopped = false;
  async function worker() {
    try {
      while (!stopped && files.length) {
        const current = stillDraft();
        if (!current) {
          stopped = true;
          return;
        }
        const file = files.shift();
        if (!uploaded(current, file)) await upload(file);
      }
    } catch (error) {
      stopped = true;
      throw error;
    }
  }
  const results = await Promise.allSettled([worker(), worker(), worker()]);
  for (const result of results) if (result.status === 'rejected') throw result.reason;
  if (stopped) return false;
  const current = stillDraft();
  if (!current) return false;
  if (assets.some((file) => file !== 'latest.json' && !uploaded(current, file)))
    throw Error('GitHub did not confirm all installer assets. Keeping the existing feed.');
  await upload('latest.json');
  return true;
}

async function attach() {
  const { version, tag, previous, draft: existing } = plan();
  let draft = existing;
  const sha = process.env.BUILD_SHA;
  if (version !== process.env.VERSION) {
    // Publishing can happen while the Mac is building. Rebuild for the new patch if needed.
    const publishedSha = api(`repos/${repo}/commits/${previous.tag_name}`).sha;
    output('rebuild', publishedSha !== sha);
    return;
  }
  // A retry of only the upload job can carry an older build than the current draft.
  if (draft && draft.target_commitish !== sha) {
    const comparison = api(`repos/${repo}/compare/${draft.target_commitish}...${sha}`);
    if (comparison.status === 'behind') return;
    if (!['ahead', 'identical'].includes(comparison.status))
      throw new Error('The draft and the build are on different histories.');
  }
  const assets = assetsFor(readdirSync('dist'), version, process.env.DESKTOP_BUILD);
  const digests = new Map();
  for (const file of assets) digests.set(file, await digest(file));
  const generated = await generateNotes(tag, sha, previous?.tag_name);
  const notes = readFileSync('dist/notes.md', 'utf8') + '\n' + generated;
  if (draft?.tag_name !== tag) {
    const refs = api(`repos/${repo}/git/matching-refs/tags/${tag}`);
    if (refs.some((r) => r.ref === 'refs/tags/' + tag)) throw new Error(tag + ' already exists.');
  }
  if (!currentBuild(sha)) return;
  if (!draft) {
    createDraft(tag, sha, version, notes);
    draft = plan().draft;
    if (!draft || draft.target_commitish !== sha || draft.tag_name !== tag)
      throw Error('Could not confirm the new installer draft.');
  }

  // New files have build-specific names. Keep the working installer until every upload succeeds.
  function stillDraft(expectedTag = tag) {
    const current = api(releasesUrl + '/' + draft.id);
    if (!current.draft) {
      output('rebuild', current.target_commitish !== sha);
      return null;
    }
    if (current.prerelease !== version.includes('-alpha.'))
      throw Error('Unexpected prerelease setting. Check the release draft.');
    if (current.tag_name !== expectedTag)
      throw new Error('The installer draft tag changed during upload.');
    return current;
  }
  if (draft.tag_name !== tag) {
    // gh release upload resolves the draft by tag. Restore it on the original ID first.
    const current = stillDraft(draft.tag_name);
    if (!current) return;
    if (!canRecover(current, version))
      throw new Error('The installer draft changed during the build.');
    patchDraft(current, tag, current.target_commitish, current.body);
  }
  const refreshed = await refreshAssets(
    assets,
    stillDraft,
    (file) =>
      uploadAsset(file, digests.get(file), stillDraft, (name, replace) =>
        sendAsset(tag, name, replace)
      ),
    digests
  );
  if (!refreshed) return;
  const current = stillDraft();
  if (!current) return;
  patchDraft(current, tag, sha, buildNotes(current.body || '', notes));
  for (const asset of current.assets) {
    if (assets.includes(asset.name)) continue;
    if (
      !managedDesktopAsset(asset.name) &&
      !/^Uuli-\d+\.\d+\.\d+(?:-alpha\.[1-9]\d*)?-macOS-arm64-\d+-\d+\.(?:dmg|models\.json|app\.tar\.gz(?:\.sig)?)$|^SHA256SUMS-\d+-\d+\.txt$/.test(
        asset.name
      )
    )
      continue;
    if (!stillDraft()) return;
    gh(['api', '-X', 'DELETE', releasesUrl + '/assets/' + asset.id]);
  }
}

if (import.meta.main) {
  if (process.argv[2] === 'plan') {
    const { version, previous } = plan();
    const sha = process.env.GITHUB_SHA;
    const released = previous && api(`repos/${repo}/commits/${previous.tag_name}`).sha === sha;
    output('build', !released && currentBuild(sha));
    output('version', version);
    output('sha', sha);
  } else if (process.argv[2] === 'current') output('current', currentBuild(process.env.BUILD_SHA));
  else if (process.argv[2] === 'attach') await attach();
  else throw new Error('Use plan, current or attach.');
}
