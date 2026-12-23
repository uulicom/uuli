// Release automation only. No cloud credentials are needed to build from source.
import { createHash, createHmac } from 'node:crypto';
import { appendFileSync, globSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { draftAssets, managedDesktopAsset } from './desktop-draft.mjs';

const json = (path) => JSON.parse(readFileSync(path, 'utf8'));
const hex12 = /^[a-f0-9]{12}$/;
const sha = /^[a-f0-9]{40}$/;
const endpoint = 'https://telemetry.uuli.com/v1/admin/builds/register';

export function target(version, commit, platform, cpu = 'arm64') {
  if (
    !/^\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(version) ||
    !sha.test(commit) ||
    !(cpu === 'arm64' || (cpu === 'x64' && platform !== 'macos')) ||
    !['macos', 'linux', 'windows'].includes(platform)
  )
    throw Error('Invalid telemetry release.');
  // One immutable map per platform and build. Keep the original ID on Arm64.
  const build =
    cpu === 'arm64'
      ? commit.slice(0, 12)
      : createHash('sha256')
          .update(commit + ':x64')
          .digest('hex')
          .slice(0, 12);
  if (cpu === 'x64' && build === commit.slice(0, 12)) throw Error('Ambiguous telemetry build.');
  return { version, build, platform };
}

export function scopedToken({ version, build, platform }, master, signer) {
  if (
    !master ||
    master.length < 32 ||
    (platform === 'macos' && !/^[A-Z0-9]{10}$/.test(signer)) ||
    (platform === 'windows' && signer !== 'New Altitude, Inc.')
  )
    throw Error('Missing telemetry release configuration.');
  return createHmac('sha256', master).update([version, build, platform].join(':')).digest('hex');
}

// Never upload source text, absolute paths, the dSYM or raw source maps.
// A bundle with multiple sources needs the private offline map to resolve a line.
export function buildMap(dir, version, commit, root = process.cwd()) {
  const manifest = json(join(dir, 'symbols.json'));
  if (manifest.version !== version || manifest.commit !== commit || !sha.test(commit))
    throw Error('Wrong telemetry symbols.');
  const symbols = {};
  for (const [id, map] of Object.entries(manifest.files)) {
    if (
      !hex12.test(id) ||
      !/^(client|server)\/[A-Za-z0-9_@+.$()\[\] /-]+\.js\.map$/.test(map) ||
      map.split('/').some((p) => !p || p === '.' || p === '..')
    )
      throw Error('Invalid telemetry symbol.');
    const { sources } = json(join(dir, map));
    const unique = new Set(
      sources.map((path) => {
        const relative = path.replaceAll('\\', '/').replace(/^(?:\.\.?\/)+/, '');
        if (relative.includes('..')) return null;
        if (/^(apps|packages)\//.test(relative)) return relative;
        return relative.startsWith('src/') ? 'apps/core/' + relative : null;
      })
    );
    const source = unique.size === 1 && [...unique][0];
    symbols[id] =
      source && /^[A-Za-z0-9_@+.$()\[\] /-]{1,512}$/.test(source)
        ? source
        : 'apps/core/build/' + map.slice(0, -4);
  }
  if (!Object.keys(symbols).length) throw Error('Missing bundle symbols.');
  for (const file of globSync('apps/desktop/src-tauri/src/**/*.rs', { cwd: root })) {
    const path = file.replaceAll('\\', '/');
    const id = createHash('sha256').update(path).digest('hex').slice(0, 12);
    if (symbols[id]) throw Error('Ambiguous telemetry symbol.');
    symbols[id] = path;
  }
  return symbols;
}

export async function register(data, key, send = fetch) {
  const body = JSON.stringify(data);
  if (!key || key.length < 32 || Buffer.byteLength(body) > 8388608)
    throw Error('Invalid telemetry registration.');
  const response = await send(endpoint, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(30000),
    headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' },
    body
  });
  if (response.status !== 204)
    throw Error('Telemetry registration failed (' + response.status + ').');
}

// Infer platforms from the published assets, even if the draft flags changed.
export function publishedTargets(version, commit, assets) {
  const names = new Set(assets.map((asset) => asset.name));
  const mac = [...names].some(
    (name) => name.startsWith('Uuli-' + version + '-macOS-arm64-') && name.endsWith('.dmg')
  );
  if (!mac) throw Error('Missing published Mac installer.');
  const targets = [target(version, commit, 'macos')];
  const desktop = [...names].filter(managedDesktopAsset);
  if (desktop.length) {
    const checksums = desktop.find((name) => name.startsWith('SHA256SUMS-desktop-'));
    const id = /^SHA256SUMS-desktop-(\d+-\d+)\.txt$/.exec(checksums ?? '')?.[1];
    if (!id || desktop.length !== 7 || !draftAssets(version, id).every((name) => names.has(name)))
      throw Error('Incomplete or mixed desktop installer set.');
    for (const platform of ['windows', 'linux'])
      for (const cpu of ['arm64', 'x64']) targets.push(target(version, commit, platform, cpu));
  }
  return targets;
}

if (import.meta.main) {
  const [, , action, platform, dir] = process.argv;
  const env = process.env;
  if (env.GITHUB_ACTIONS !== 'true') throw Error('Release CI only.');
  const commit = env.UULI_BUILD_SHA;
  const version = env.VERSION;
  if (action === 'activate') {
    const event = json(env.GITHUB_EVENT_PATH);
    if (
      env.GITHUB_EVENT_NAME !== 'release' ||
      event.action !== 'published' ||
      event.release.draft ||
      event.release.tag_name !== 'v' + version ||
      env.GITHUB_SHA !== commit
    )
      throw Error('Expected a published release at the exact build commit.');
    for (const release of publishedTargets(version, commit, event.release.assets)) {
      await register(
        { ...release, active: true, releasedAt: event.release.published_at },
        env.CI_PUBLISH_TOKEN
      );
    }
  } else {
    const release = target(version, commit, platform, process.arch);
    if ({ win32: 'windows', darwin: 'macos', linux: 'linux' }[process.platform] !== platform)
      throw Error('Unexpected telemetry platform.');
    if (
      env.GITHUB_REF !== 'refs/heads/main' ||
      !['push', 'workflow_dispatch'].includes(env.GITHUB_EVENT_NAME)
    )
      throw Error('Only main can stage telemetry.');
    if (action === 'derive') {
      const token = scopedToken(release, env.UULI_TELEMETRY_MASTER_KEY, env.UULI_TELEMETRY_SIGNER);
      console.log('::add-mask::' + token);
      appendFileSync(env.GITHUB_OUTPUT, 'token=' + token + '\nbuild=' + release.build + '\n');
    } else if (action === 'verify') {
      // Fail the build if Tauri bypassed the credential or reused an uninstrumented shell.
      const token = env.UULI_TELEMETRY_BUILD_TOKEN;
      if (!/^[a-f0-9]{64}$/.test(token) || !readFileSync(dir).includes(token))
        throw Error('The desktop shell is missing its scoped diagnostics credential.');
    } else if (action === 'stage') {
      const symbols = buildMap(dir, release.version, commit);
      writeFileSync(join(dir, 'build-map-' + release.build + '.json'), JSON.stringify(symbols), {
        mode: 0o600
      });
      await register(
        { ...release, active: false, releasedAt: new Date().toISOString(), symbols },
        env.CI_PUBLISH_TOKEN
      );
    } else throw Error('Unknown telemetry action.');
  }
}
