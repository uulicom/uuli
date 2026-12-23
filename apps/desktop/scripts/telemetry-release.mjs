// Release automation only. No cloud credentials are needed to build from source.
import { createHash, createHmac } from 'node:crypto';
import { appendFileSync, globSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const json = (path) => JSON.parse(readFileSync(path, 'utf8'));
const hex12 = /^[a-f0-9]{12}$/;
const sha = /^[a-f0-9]{40}$/;
const endpoint = 'https://telemetry.uuli.com/v1/admin/builds/register';

export function target(version, commit, platform) {
  if (
    !/^\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(version) ||
    !sha.test(commit) ||
    !['macos', 'linux', 'windows'].includes(platform)
  )
    throw Error('Invalid telemetry release.');
  return { version, build: commit.slice(0, 12), platform };
}

export function scopedToken({ version, build, platform }, master, signer) {
  if (
    !master ||
    master.length < 32 ||
    (platform === 'macos' && !/^[A-Z0-9]{10}$/.test(signer)) ||
    (platform === 'windows' && !/^[a-f0-9]{64}$/.test(signer))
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

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [, , action, platform, dir] = process.argv;
  const env = process.env;
  if (env.GITHUB_ACTIONS !== 'true') throw Error('Release CI only.');
  const commit = env.UULI_BUILD_SHA;
  const release = target(env.VERSION, commit, platform);
  if (action === 'activate') {
    const event = json(env.GITHUB_EVENT_PATH);
    if (
      env.GITHUB_EVENT_NAME !== 'release' ||
      event.action !== 'published' ||
      event.release.draft ||
      event.release.tag_name !== 'v' + release.version ||
      env.GITHUB_SHA !== commit
    )
      throw Error('Expected a published release at the exact build commit.');
    await register(
      { ...release, active: true, releasedAt: event.release.published_at },
      env.CI_PUBLISH_TOKEN
    );
  } else {
    if (env.GITHUB_REF !== 'refs/heads/main') throw Error('Only main can stage telemetry.');
    if (action === 'derive') {
      const token = scopedToken(release, env.UULI_TELEMETRY_MASTER_KEY, env.UULI_TELEMETRY_SIGNER);
      console.log('::add-mask::' + token);
      appendFileSync(env.GITHUB_OUTPUT, 'token=' + token + '\nbuild=' + release.build + '\n');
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
