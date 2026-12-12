#!/usr/bin/env node
// Fetches Uuli's own voice engine once, into packages/models/assets/pocket-tts, so the app can
// bundle it and never download anything at run time
// (docs/decisions/2026-12-04_uuli-speaks-with-its-own-voice.md):
//
//   npm run fetch-voice -w @uuli/models                       this computer's program
//   npm run fetch-voice -w @uuli/models -- --target win32-x64 another system's too
//
// Kyutai's Pocket TTS program (MIT) from its GitHub release, and its English model with voice
// copying (CC BY 4.0) from Hugging Face. Every file is checked against a pinned SHA-256.
//
// The model sits behind Kyutai's terms page. Once per Hugging Face account:
//   1. Open https://huggingface.co/kyutai/pocket-tts signed in, and accept the terms.
//   2. Sign this computer in: `uvx hf auth login` (a read token), or set HF_TOKEN.
//
// Uuli's voice itself (voices/uuli.safetensors) is not fetched by this script: it is a lent test
// voice for now, and the app leaves it out of every build unless UULI_TEST_VOICE=1.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', 'assets', 'pocket-tts');

const RELEASE = {
  tag: 'v4.0.1',
  program: '3.3.0',
  // From the release's SHA256SUMS.
  targets: {
    'darwin-arm64': {
      triple: 'aarch64-apple-darwin',
      archive: 'tar.gz',
      sha256: 'ee9ca6c7c000ee72c5846e3a8ba01d08f56636d94a614d2259c3f12b8fd69afa'
    },
    'darwin-x64': {
      triple: 'x86_64-apple-darwin',
      archive: 'tar.gz',
      sha256: 'f04baa94d4fc47a689cc9f11ca2b0ba869dc002f9e78e15d387c6ecaeb1d654b'
    },
    'linux-arm64': {
      triple: 'aarch64-unknown-linux-gnu',
      archive: 'tar.gz',
      sha256: '2b9a727bffd86ea6d73370d675cbd91a7db118f11b7f5a60343c2d5da12b187a'
    },
    'linux-x64': {
      triple: 'x86_64-unknown-linux-gnu',
      archive: 'tar.gz',
      sha256: '9abff0aa138a804e44052952d8c3bdaae247fb267ca8f4b83fe178897d1a0559'
    },
    'win32-x64': {
      triple: 'x86_64-pc-windows-msvc',
      archive: 'zip',
      sha256: '98753041f2e65744b989776f87bccb93f1f574a08afe1890c5427ec94cd6309c'
    }
  }
};

// The default English model (Kyutai's english.yaml: the same weights as english_2026-10).
const CONFIG = {
  url: 'https://raw.githubusercontent.com/kyutai-labs/pocket-tts/a922b912dfa366975294afb568d815b305acde5d/pocket_tts/config/english.yaml',
  sha256: '8d0995b68708db77558b1a385df1fca7fd2f3d240da7619f864a9d37a7154af6'
};
const MODEL = {
  url: 'https://huggingface.co/kyutai/pocket-tts/resolve/db04f0e653473e5c7333c69686ac92b7460b0c1d/languages/english/model.safetensors',
  sha256: 'bc96b82436c5ec00d3118ef3b01bc3358423e1766ecae3dca0aeea84789e7d74',
  gated: true
};
const TOKENIZER = {
  url: 'https://huggingface.co/kyutai/pocket-tts-without-voice-cloning/resolve/00eac05ed3d16bdc3f6b5d598874019c34a89214/languages/english/tokenizer.json',
  sha256: 'f498428e1eafee50492f7be13dc9bfafcfc12e508cd0eb1b01c92ecd5d8c6687'
};

const HOW_TO_ACCESS = `Kyutai keeps the model with voice copying behind a terms page. Once per Hugging Face account:
  1. Open https://huggingface.co/kyutai/pocket-tts signed in, and accept the terms.
  2. Sign this computer in: \`uvx hf auth login\` with a read token, or set HF_TOKEN.
Then run this again.`;

function hfToken() {
  if (process.env.HF_TOKEN) return process.env.HF_TOKEN.trim();
  const home = process.env.HF_HOME ?? join(homedir(), '.cache', 'huggingface');
  const file = join(home, 'token');
  return existsSync(file) ? readFileSync(file, 'utf8').trim() : null;
}

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

async function download(what, { url, sha256: want, gated }) {
  const headers = {};
  const token = gated ? hfToken() : null;
  if (gated && !token)
    throw new Error(`No Hugging Face sign-in on this computer.\n${HOW_TO_ACCESS}`);
  if (token) headers.authorization = `Bearer ${token}`;
  let r;
  for (let attempt = 1; ; attempt++) {
    try {
      r = await fetch(url, { headers, redirect: 'follow' });
      break;
    } catch (e) {
      // A dropped connection: try twice more before giving up.
      if (attempt === 3) throw new Error(`${what}: ${e instanceof Error ? e.message : e} (${url})`);
      await new Promise((res) => setTimeout(res, 2000 * attempt));
    }
  }
  if (r.status === 401 || r.status === 403)
    throw new Error(`Hugging Face refused ${what} (${r.status}).\n${HOW_TO_ACCESS}`);
  if (!r.ok) throw new Error(`${what}: ${r.status} ${r.statusText} from ${url}`);
  const buf = Buffer.from(await r.arrayBuffer());
  const got = sha256(buf);
  if (got !== want)
    throw new Error(`${what} is not the pinned file: sha256 ${got}, expected ${want}`);
  return buf;
}

/** The file already there, if it is the pinned one. */
function have(file, want) {
  return existsSync(file) && sha256(readFileSync(file)) === want;
}

async function fetchProgram(target) {
  const t = RELEASE.targets[target];
  if (!t)
    throw new Error(
      `No Pocket TTS program for ${target}. Kyutai builds: ${Object.keys(RELEASE.targets).join(', ')}`
    );
  const exe = target.startsWith('win32') ? 'pocket-tts.exe' : 'pocket-tts';
  const dest = join(ROOT, target);
  const stamp = join(dest, 'ARCHIVE.sha256');
  if (
    existsSync(join(dest, exe)) &&
    existsSync(stamp) &&
    readFileSync(stamp, 'utf8').trim() === t.sha256
  ) {
    console.log(`  ${target}: already here`);
    return;
  }
  const name = `pocket-tts-${RELEASE.program}-${t.triple}`;
  const url = `https://github.com/kyutai-labs/pocket-tts/releases/download/${RELEASE.tag}/${name}.${t.archive}`;
  console.log(`  ${target}: ${url}`);
  const buf = await download(`the ${target} program`, { url, sha256: t.sha256 });
  const work = mkdtempSync(join(tmpdir(), 'uuli-pocket-tts-'));
  try {
    const archive = join(work, `${name}.${t.archive}`);
    writeFileSync(archive, buf);
    // bsdtar reads both kinds; Windows 10 and later ship it as tar.exe.
    execFileSync('tar', ['-xf', archive, '-C', work], { stdio: 'inherit' });
    const unpacked = join(work, name);
    rmSync(dest, { recursive: true, force: true });
    mkdirSync(dest, { recursive: true });
    for (const f of readdirSync(unpacked)) copyFileSync(join(unpacked, f), join(dest, f));
    if (!target.startsWith('win32')) chmodSync(join(dest, exe), 0o755);
    writeFileSync(stamp, t.sha256 + '\n');
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

async function fetchModel() {
  const dir = join(ROOT, 'model');
  mkdirSync(dir, { recursive: true });
  for (const [what, file, spec] of [
    ['the model', 'model.safetensors', MODEL],
    ['the tokenizer', 'tokenizer.json', TOKENIZER]
  ]) {
    const path = join(dir, file);
    if (have(path, spec.sha256)) {
      console.log(`  ${file}: already here`);
      continue;
    }
    console.log(`  ${file}: ${spec.url}`);
    writeFileSync(path, await download(what, spec));
  }
  // Kyutai's config, pointed at the two files beside it. Paths are relative: the program runs
  // in this folder, so the app can move.
  const config = (await download('the config', CONFIG)).toString('utf8');
  const local = config
    .replace(/^weights_path: .*$/m, 'weights_path: model.safetensors')
    .replace(/^weights_path_without_voice_cloning: .*\n/m, '')
    .replace(/^(\s*)tokenizer_path: .*$/m, '$1tokenizer_path: tokenizer.json');
  if (/hf:\/\//.test(local))
    throw new Error('The config still names a file online; update fetch-voice.mjs.');
  writeFileSync(join(dir, 'english.yaml'), local);
}

const args = process.argv.slice(2);
const targets = [`${process.platform}-${process.arch}`];
for (let i = 0; i < args.length; i++)
  if (args[i] === '--target' && args[i + 1]) targets.push(args[++i]);

try {
  console.log('Pocket TTS program:');
  for (const t of new Set(targets)) await fetchProgram(t);
  console.log('Model (English, with voice copying):');
  await fetchModel();
  mkdirSync(join(ROOT, 'voices'), { recursive: true });
  writeFileSync(
    join(ROOT, 'NOTICE.txt'),
    [
      "Kyutai Pocket TTS, bundled as Uuli's own voice engine.",
      `Program: pocket-tts ${RELEASE.program} (release ${RELEASE.tag}), MIT license, see <target>/LICENSE.`,
      'Model: kyutai/pocket-tts, English, by Kyutai, licensed CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/).',
      'Kyutai prohibits voice impersonation or cloning without explicit and lawful consent.',
      ''
    ].join('\n')
  );
  writeFileSync(
    join(ROOT, 'VERSIONS.json'),
    JSON.stringify(
      {
        release: RELEASE.tag,
        program: RELEASE.program,
        model: MODEL.url,
        tokenizer: TOKENIZER.url,
        config: CONFIG.url
      },
      null,
      2
    ) + '\n'
  );
  const voice = join(ROOT, 'voices', 'uuli.safetensors');
  console.log(
    existsSync(voice)
      ? `Uuli's voice: ${voice}`
      : `Uuli's voice is not here yet: put a Pocket TTS voice file at ${voice}`
  );
  console.log(`Done: ${ROOT}`);
} catch (e) {
  console.error(String(e instanceof Error ? e.message : e));
  process.exit(1);
}
