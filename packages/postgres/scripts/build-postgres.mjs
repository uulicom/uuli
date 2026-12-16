#!/usr/bin/env node
// Builds the Postgres Uuli runs beside itself
// (docs/decisions/2026-12-04_uuli-runs-its-own-postgres.md): PostgreSQL and pgvector from their
// published sources, each checked against a pinned SHA-256, into packages/postgres/assets/<target>.
// Run once before a build, like the models: npm run build-postgres -w @uuli/postgres
//
// The result is relocatable (every library found next to the binary that loads it), needs nothing
// the Mac does not ship (no ICU, readline or OpenSSL: Uuli reaches it over a private socket), is
// signed ad hoc so Apple silicon runs it, and is proved by starting it from a copy in another
// folder and running pgvector and English full text search.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  lstatSync,
  realpathSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { cpus, tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { textLocale } from '../src/locale.ts';

/** The versions Uuli ships. Postgres stays on 18, the major version PGlite runs (18.6). */
export const POSTGRES = {
  version: '18.7',
  url: 'https://ftp.postgresql.org/pub/source/v18.7/postgresql-18.7.tar.bz2',
  // As published at the same address with .sha256, checked 2026-12-04.
  sha256: '441dfae4280cae3e0425e5f876f80559fb0731c140f1aae22b3e5a54d0411bfd'
};
export const PGVECTOR = {
  version: '0.8.7',
  url: 'https://github.com/pgvector/pgvector/archive/refs/tags/v0.8.7.tar.gz',
  // pgvector publishes no checksum; this is the tag's archive as downloaded 2026-12-04.
  sha256: 'cac0b10c360f05b2d521200105ba3697e773d4cd3731f5a915a7e37ebe0bea85'
};

/** The programs Uuli needs at run time; the rest of a Postgres install is left out. */
const KEEP_BIN = ['postgres', 'initdb', 'pg_ctl', 'psql', 'pg_isready', 'pg_dump', 'pg_restore'];

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const target = `${process.platform}-${process.arch}`;
const out = join(root, 'assets', target);
const work = join(root, '.build');

function sh(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { stdio: 'inherit', ...opts });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} failed (${r.status})`);
}

function fetchChecked(src, file) {
  const path = join(work, file);
  if (!existsSync(path)) {
    console.log(`Downloading ${src.url}`);
    sh('curl', ['-sSfL', '-o', path, src.url]);
  }
  const got = createHash('sha256').update(readFileSync(path)).digest('hex');
  if (got !== src.sha256) {
    rmSync(path, { force: true });
    throw new Error(`${file}: SHA-256 ${got} is not the pinned ${src.sha256}`);
  }
  return path;
}

/** Every Mach-O file under a folder: the programs and the libraries. */
function machO(dir) {
  const found = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    // Symbolic links (libpq.5.dylib to libpq.5.17.dylib) are left to their targets.
    const s = lstatSync(p);
    if (s.isDirectory()) found.push(...machO(p));
    else if (s.isFile()) {
      const head = readFileSync(p).subarray(0, 4).toString('hex');
      // 64-bit Mach-O, either byte order, and universal (fat) files.
      if (['cffaedfe', 'feedfacf', 'cafebabe'].includes(head)) found.push(p);
    }
  }
  return found;
}

/** Replaces every symbolic link under a folder with a copy of what it points to. */
function dereference(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const s = lstatSync(p);
    if (s.isSymbolicLink()) {
      const real = realpathSync(p);
      rmSync(p);
      cpSync(real, p);
    } else if (s.isDirectory()) dereference(p);
  }
}

/** Points every library a file loads from the install folder at a path relative to that file. */
function relocate(file) {
  const deps = execFileSync('otool', ['-L', file], { encoding: 'utf8' })
    .split('\n')
    .slice(1)
    .map((l) => l.trim().split(' (')[0])
    .filter((d) => d.startsWith(out));
  for (const dep of deps) {
    const rel = relative(dirname(file), dep);
    sh('install_name_tool', ['-change', dep, `@loader_path/${rel}`, file]);
  }
  if (file.endsWith('.dylib') && file.includes(`${join(out, 'lib')}/lib`)) {
    sh('install_name_tool', ['-id', `@loader_path/${file.split('/').pop()}`, file]);
  }
}

function buildMac() {
  rmSync(out, { recursive: true, force: true });
  mkdirSync(work, { recursive: true });
  const pgTar = fetchChecked(POSTGRES, `postgresql-${POSTGRES.version}.tar.bz2`);
  const vecTar = fetchChecked(PGVECTOR, `pgvector-${PGVECTOR.version}.tar.gz`);
  const src = join(work, `postgresql-${POSTGRES.version}`);
  const vec = join(work, `pgvector-${PGVECTOR.version}`);
  rmSync(src, { recursive: true, force: true });
  rmSync(vec, { recursive: true, force: true });
  sh('tar', ['-xjf', pgTar, '-C', work]);
  sh('tar', ['-xzf', vecTar, '-C', work]);

  // The app's own oldest macOS, so the binaries run wherever the app does.
  const env = {
    ...process.env,
    MACOSX_DEPLOYMENT_TARGET: '13.0',
    CFLAGS: '-O2 -mmacosx-version-min=13.0',
    LDFLAGS: '-mmacosx-version-min=13.0'
  };
  const jobs = String(Math.max(2, cpus().length));
  sh(
    './configure',
    [
      `--prefix=${out}`,
      '--without-icu',
      '--without-readline',
      '--without-openssl',
      '--without-llvm',
      '--without-perl',
      '--without-python',
      '--without-tcl',
      '--without-gssapi',
      '--without-ldap',
      '--without-pam',
      '--without-libxml',
      '--without-libxslt',
      '--without-lz4',
      '--without-zstd'
    ],
    { cwd: src, env }
  );
  sh('make', ['-j', jobs], { cwd: src, env });
  sh('make', ['install'], { cwd: src, env });
  // OPTFLAGS empty: no -march=native, so the vectors code runs on every Apple silicon chip, not
  // only the one that built it.
  const pgConfig = join(out, 'bin', 'pg_config');
  sh('make', ['-j', jobs, 'OPTFLAGS=', `PG_CONFIG=${pgConfig}`], { cwd: vec, env });
  sh('make', ['install', 'OPTFLAGS=', `PG_CONFIG=${pgConfig}`], { cwd: vec, env });

  // Only what runs: no headers, no build tooling, no static libraries, no other programs.
  rmSync(join(out, 'include'), { recursive: true, force: true });
  rmSync(join(out, 'lib', 'pgxs'), { recursive: true, force: true });
  rmSync(join(out, 'lib', 'pkgconfig'), { recursive: true, force: true });
  for (const f of readdirSync(join(out, 'lib')))
    if (f.endsWith('.a')) rmSync(join(out, 'lib', f), { force: true });
  for (const f of readdirSync(join(out, 'bin')))
    if (!KEEP_BIN.includes(f)) rmSync(join(out, 'bin', f), { force: true });
  rmSync(join(out, 'share', 'doc'), { recursive: true, force: true });
  rmSync(join(out, 'share', 'man'), { recursive: true, force: true });

  // No symbolic links: the app bundler may skip or mangle them, so each becomes a copy of its file
  // (libpq.5.dylib is what the programs load; it was a link to libpq.5.18.dylib).
  dereference(out);

  const files = machO(out);
  for (const f of files) relocate(f);
  for (const f of files) sh('strip', ['-x', f]);
  // Changing a Mach-O file breaks its signature, and Apple silicon runs nothing unsigned.
  for (const f of files) sh('codesign', ['--force', '--sign', '-', f]);

  writeFileSync(
    join(out, 'VERSIONS.json'),
    JSON.stringify({ postgres: POSTGRES.version, pgvector: PGVECTOR.version, target }, null, 2) +
      '\n'
  );
}

/** Starts the build from a copy in another folder and checks what Uuli relies on. */
function selfTest() {
  const moved = mkdtempSync(join(tmpdir(), 'uuli-pg-test-'));
  try {
    const home = join(moved, 'pg');
    cpSync(out, home, { recursive: true });
    const data = join(moved, 'data');
    const sock = join(moved, 's');
    mkdirSync(sock, { mode: 0o700 });
    const user = process.env.USER ?? 'postgres';
    sh(join(home, 'bin', 'initdb'), [
      '-D',
      data,
      '-U',
      user,
      '--auth-local=peer',
      '--auth-host=reject',
      '--encoding=UTF8',
      '--locale-provider=libc',
      '--locale=C',
      `--lc-ctype=${textLocale()}`,
      '-N'
    ]);
    sh(join(home, 'bin', 'pg_ctl'), [
      '-D',
      data,
      '-o',
      `-k ${sock} -c listen_addresses=''`,
      '-w',
      '-l',
      join(moved, 'log'),
      'start'
    ]);
    try {
      const sql = [
        'create extension vector;',
        "select ('[1,2,3]'::vector <=> '[1,2,4]'::vector) < 0.01 as near;",
        "select to_tsvector('english', 'Running dogs') @@ to_tsquery('english', 'run:*') as words;",
        'create table t (e vector(3)); create index on t using hnsw (e vector_cosine_ops);',
        "select current_setting('server_version') || '/' || extversion from pg_extension where extname = 'vector';"
      ].join(' ');
      const r = execFileSync(
        join(home, 'bin', 'psql'),
        ['-h', sock, '-d', 'postgres', '-At', '-c', sql],
        {
          encoding: 'utf8'
        }
      );
      console.log(r.trim());
      if (!r.trim().endsWith(`${POSTGRES.version}/${PGVECTOR.version}`))
        throw new Error('Unexpected running Postgres or pgvector version');
      if (r.match(/^t$/gm)?.length !== 2)
        throw new Error('pgvector or full text search did not answer as expected');
    } finally {
      sh(join(home, 'bin', 'pg_ctl'), ['-D', data, '-m', 'fast', '-w', 'stop']);
    }
  } finally {
    rmSync(moved, { recursive: true, force: true });
  }
}

if (process.platform === 'darwin' && process.arch === 'arm64') {
  if (process.argv.includes('--verify-only')) {
    const versions = JSON.parse(readFileSync(join(out, 'VERSIONS.json'), 'utf8'));
    if (
      versions.postgres !== POSTGRES.version ||
      versions.pgvector !== PGVECTOR.version ||
      versions.target !== target
    )
      throw new Error('The cached Postgres build does not match the pinned versions and target');
  } else buildMac();
  selfTest();
  console.log(`Postgres ${POSTGRES.version} with pgvector ${PGVECTOR.version} is in ${out}`);
} else {
  // Windows and Linux keep PGlite until their build is made and checked on those systems
  // (the `postgres-native` row in @uuli/platform's capability table).
  console.error(`No Postgres build for ${target} yet: Uuli uses PGlite there.`);
  process.exit(1);
}
