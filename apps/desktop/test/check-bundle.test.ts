// check-bundle on a small invented bundle: a clean one passes, and each thing a release must not
// carry fails it. No real app, models or signing.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { SETUP_SCRIPT } from '../../core/src/lib/flow/setup-script.ts';
import { pruneOnnx, shipsWithPacks, stagesModelFile, stagesOcrFile } from '../scripts/stage.ts';
import { stageWindowsModels, windowsModels } from '../scripts/windows-models.ts';
import { NEEDED, checkApp, checkServer, checkWindowsServer } from '../scripts/check-bundle.ts';
import { type ShippingManifest } from '../../../packages/models/scripts/shipping.ts';

const MODELS = 'packages/models/assets';
const MODEL_TEXT = 'the speech model';
const manifest: ShippingManifest = {
  tag: 'models-test',
  assets: [
    { name: 'models.tar', bytes: 1, sha256: 'a'.repeat(64), holds: 'models' },
    { name: 'pocket-tts.tar', bytes: 1, sha256: 'b'.repeat(64), holds: 'speech' }
  ],
  never: ['voice-testing-only.tar'],
  speechFiles: {
    'pocket-tts/voices/uuli.safetensors': createHash('sha256').update('x').digest('hex'),
    'pocket-tts/model/model.safetensors': createHash('sha256').update(MODEL_TEXT).digest('hex')
  }
};

let work: string;
let server: string;

function put(path: string, text = 'x'): void {
  mkdirSync(dirname(join(server, path)), { recursive: true });
  writeFileSync(join(server, path), text);
}

function stamp(tag: string, files: string[]): void {
  put(`${MODELS}/RELEASE.json`, JSON.stringify({ tag, files }));
}

/** A server folder with every piece a release needs and nothing else. */
beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), 'uuli-check-bundle-'));
  server = join(work, 'Uuli.app', 'Contents', 'Resources', 'server');
  for (const piece of NEEDED) {
    if (piece.endsWith('model.safetensors')) put(piece, MODEL_TEXT);
    else if (/\/(Xenova|onnx-community|uuli)\//.test(piece)) put(`${piece}/onnx/model.onnx`);
    else put(piece);
  }
  const clips: Record<string, string> = {};
  for (const line of Object.values(SETUP_SCRIPT).flat()) {
    const id = createHash('sha256').update(line).digest('hex');
    put('setup-clips/' + id + '.m4a');
    clips[id] = createHash('sha256').update('x').digest('hex');
  }
  put('setup-clips/clips.json', JSON.stringify(clips));
  put('node_modules/left-pad/index.js');
  put('node_modules/dotenv/.env.example');
  stamp('models-test', ['models.tar', 'pocket-tts.tar']);
});
afterEach(() => rmSync(work, { recursive: true, force: true }));

const check = () => checkServer(server, manifest);

test('Windows staging copies only reviewed engines, models and voices', () => {
  const pins = windowsModels();
  assert.ok(pins.has('pocket-tts/win32-x64/pocket-tts.exe'));
  assert.ok(pins.has('pocket-tts/voices/uuli.safetensors'));
  assert.ok(!pins.has('pocket-tts/model/model.safetensors'));
  assert.ok(pins.has('runtime-packs'));
  assert.ok(![...pins.keys()].some((p) => p.startsWith('onnx-community/')));
  assert.ok(![...pins.keys()].some((p) => p.startsWith('dictation/')));
  assert.ok(![...pins.keys()].some((p) => /^(Xenova|uuli)\//.test(p)));
  assert.ok(![...pins.keys()].some((p) => /decima|darwin|multilingual-e5-base/.test(p)));
  const engine = 'pocket-tts/win32-x64/pocket-tts.exe';
  put(MODELS + '/' + engine);
  put(MODELS + '/pocket-tts/voices/private.safetensors');
  put(MODELS + '/dictation/private.wav');
  const whisper = 'onnx-community/whisper-base.en/onnx/encoder_model.onnx';
  put(MODELS + '/' + whisper);
  const dest = join(work, 'models');
  stageWindowsModels(join(server, MODELS), dest);
  assert.ok(existsSync(join(dest, engine)));
  assert.ok(existsSync(join(dest, 'runtime-packs')));
  assert.ok(!existsSync(join(dest, whisper)));
  assert.ok(!existsSync(join(dest, 'pocket-tts/voices/private.safetensors')));
  assert.ok(!existsSync(join(dest, 'pocket-tts/darwin-arm64')));
  assert.ok(!existsSync(join(dest, 'dictation/private.wav')));
});

test('Windows preflight rejects tampered, missing and extra files and a leaked key', async () => {
  put(MODELS + '/pocket-tts/win32-x64/pocket-tts.exe', 'different');
  put(MODELS + '/private.onnx');
  put(MODELS + '/runtime-packs', 'bad stamp');
  put('test.key', '-----BEGIN PRIVATE KEY-----');
  const errors = await checkWindowsServer(server);
  assert.ok(errors.includes('Changed Windows model file: pocket-tts/win32-x64/pocket-tts.exe'));
  assert.ok(errors.includes('Missing Windows model file: pocket-tts/win32-x64/LICENSE'));
  assert.ok(errors.includes('Unexpected model file: private.onnx'));
  assert.ok(errors.includes('Changed Windows model file: runtime-packs'));
  assert.ok(errors.includes('a key, certificate or keychain: test.key'));
});

test('Windows requires intact offline clips before signing and after installation', async () => {
  const line = Object.values(SETUP_SCRIPT).flat()[0];
  const id = createHash('sha256').update(line).digest('hex');
  const checkClips = async () =>
    (await checkWindowsServer(server)).filter((e) => /clip|audio/.test(e));
  assert.deepEqual(await checkClips(), []);
  put('setup-clips/' + id + '.m4a', 'tampered');
  assert.ok((await checkClips()).includes('Missing or altered setup clip ' + id));
  rmSync(join(server, 'setup-clips'), { recursive: true });
  assert.ok((await checkClips()).includes('Missing setup clip manifest'));
  assert.ok(
    !(await checkWindowsServer(server, process.arch, true)).some((e) => e.includes('clip'))
  );
});

test('a clean bundle passes', async () => {
  assert.deepEqual(await check(), []);
});

test('a pack-based release keeps only the target engine and approved voice', async () => {
  for (const target of ['darwin-arm64', 'linux-x64', 'linux-arm64', 'win32-x64', 'win32-arm64']) {
    for (const path of [
      'Xenova',
      'uuli',
      'pocket-tts/model',
      'onnx-community',
      'dictation',
      'dictation/parakeet-v2/encoder-model.int8.onnx'
    ])
      assert.equal(shipsWithPacks(join(path), target), false);
    assert.ok(shipsWithPacks(join('pocket-tts/voices/uuli.safetensors'), target));
    assert.ok(shipsWithPacks(join('pocket-tts', target, 'pocket-tts'), target));
    assert.ok(!shipsWithPacks(join('pocket-tts', 'darwin-x64', 'pocket-tts'), target));
  }
  assert.deepEqual(await checkServer(server, { ...manifest, dictation: 'parakeet-v2' }), []);
  mkdirSync(join(server, MODELS, 'dictation'));
  assert.deepEqual(await check(), ['Bundled runtime model: dictation']);
});

test('Linux ships one CPU binding and no extra providers', async () => {
  const dir = 'node_modules/onnxruntime-node';
  const libs = dir + '/bin/napi-v6/linux/x64/';
  for (const provider of ['cuda', 'tensorrt', 'shared'])
    put(libs + 'libonnxruntime_providers_' + provider + '.so');
  put(libs + 'libonnxruntime.so.1');
  put(libs + 'onnxruntime_binding.node');
  assert.equal((await check()).filter((p) => p.includes('ONNX provider')).length, 3);
  pruneOnnx(join(server, dir), 'linux', 'x64');
  assert.ok(existsSync(join(server, libs, 'libonnxruntime.so.1')));
  assert.ok(existsSync(join(server, libs, 'onnxruntime_binding.node')));
  assert.deepEqual(await check(), []);
  put('node_modules/nested/' + libs + 'onnxruntime_binding.node');
  assert.match((await check()).join(' '), /Duplicate ONNX binding/);
});

test('extra setup clips fail the release', async () => {
  put('setup-clips/extra.m4a');
  assert.equal((await check()).length, 1);
});

test('a full Windows bundle only takes the Windows speech engine and approved voice', () => {
  const stage = (...path: string[]) => stagesModelFile(join('pocket-tts', ...path), 'win32-x64');
  assert.equal(stage('darwin-arm64'), false);
  assert.equal(stage('linux-x64', 'pocket-tts'), false);
  assert.equal(stage('win32-x64', 'pocket-tts.exe'), true);
  assert.equal(stage('voices', 'uuli.safetensors'), true);
  assert.equal(stage('voices', 'alternate.safetensors'), false);
});

test('a full development bundle keeps both supported embedders and leaves out the evaluation model', async () => {
  const base = 'Xenova/multilingual-e5-base';
  for (const model of ['Xenova/bge-small-en-v1.5', 'Xenova/multilingual-e5-small', base]) {
    assert.equal(stagesModelFile(join(model)), model !== base);
    assert.equal(stagesModelFile(join(model, 'onnx', 'model_quantized.onnx_data')), model !== base);
  }
  put(`${MODELS}/${base}/onnx/model_quantized.onnx_data`);
  assert.deepEqual(await check(), [
    'Bundled runtime model: Xenova',
    `an evaluation model: ${MODELS}/${base}`
  ]);
});

test('an unapproved voice fails at the approved path and under any other name', async () => {
  put(`${MODELS}/pocket-tts/voices/uuli.safetensors`, 'a voice');
  put('node_modules/somewhere/renamed.safetensors', 'a voice');
  put(`${MODELS}/pocket-tts/voices/notes.txt`, 'beside a voice');
  put('apps/core/build/greeting.wav', 'a clip');
  const problems = await check();
  assert.equal(problems.length, 4);
  for (const line of problems)
    assert.match(
      line,
      /^(a voice or audio file that shipping\.json|not the file shipping\.json lists: .*voices\/uuli\.safetensors)/
    );
});

test('a voice put in place of the listed speech model fails it', async () => {
  put(`${MODELS}/pocket-tts/model/model.safetensors`, 'a voice');
  assert.deepEqual(await check(), [
    'Bundled runtime model: pocket-tts/model',
    `not the file shipping.json lists: ${MODELS}/pocket-tts/model/model.safetensors`
  ]);
});

test('source maps and native symbols fail the bundle check', async () => {
  put('apps/core/build/client/chunk.js.map.br');
  put('apps/core/build/server/entry.js.map');
  put('apps/core/build/client/chunk.js.map.gz');
  put('bin/uuli.dSYM/Contents/Resources/DWARF/uuli');
  put('apps/core/build/client/inline.js', '//# sourceMappingURL=data:application/json;base64,e30=');
  const problems = await check();
  assert.equal(problems.length, 5);
  for (const line of problems) assert.match(line, /^private build symbols: /);
});

test('a .env file fails it, an example of one does not', async () => {
  put('apps/core/.env', 'TOKEN=1');
  put('apps/core/.env.local', 'TOKEN=1');
  assert.deepEqual(await check(), [
    'a .env file: apps/core/.env',
    'a .env file: apps/core/.env.local'
  ]);
});

test('a key fails it, by its name or by how it opens', async () => {
  // In two pieces, so secret scanners do not flag this file.
  const key =
    '-----BEGIN OPENSSH ' + 'PRIVATE KEY-----\nabc\n-----END OPENSSH ' + 'PRIVATE KEY-----\n';
  put('apps/core/build/notes.txt', key);
  put('node_modules/x/AuthKey_ABC123.p8', 'x');
  put('node_modules/x/identity.p12', 'x');
  put('node_modules/x/signing.keychain-db', 'x');
  put('node_modules/x/id_ed25519', 'x');
  const problems = await check();
  assert.equal(problems.length, 5);
  for (const line of problems) assert.match(line, /^a key, certificate or keychain: /);
});

test("a database's data fails it", async () => {
  put('packages/postgres/assets/darwin-arm64/data/PG_VERSION', '17');
  put('apps/core/pgdata/postmaster.pid', '1');
  put('Application Support/Uuli/settings.json', '{}');
  put('Uuli (dev)/memory/base/1', 'x');
  const problems = await check();
  assert.deepEqual(problems.sort(), [
    "a database's data: apps/core/pgdata/postmaster.pid",
    "a database's data: packages/postgres/assets/darwin-arm64/data/PG_VERSION",
    'a file from a Uuli home folder: Application Support/Uuli/settings.json',
    'a file from a Uuli home folder: Uuli (dev)/memory/base/1'
  ]);
});

test('a git folder and a speech program for another system fail it', async () => {
  put('node_modules/x/.git/config');
  put(`${MODELS}/pocket-tts/win32-x64/pocket-tts.exe`);
  assert.deepEqual((await check()).sort(), [
    `a Pocket TTS program for another system: ${MODELS}/pocket-tts/win32-x64/pocket-tts.exe`,
    'a git folder: node_modules/x/.git/config'
  ]);
});

test('a link out of the bundle fails it, a link inside does not', async () => {
  const outside = join(work, 'voice.safetensors');
  writeFileSync(outside, 'a voice');
  symlinkSync(outside, join(server, 'node_modules', 'left-pad', 'data.bin'));
  symlinkSync(join(server, 'bin', 'uuli-calendar'), join(server, 'bin', 'calendar'));
  assert.deepEqual(await check(), [
    'a link that leads out of the bundle: node_modules/left-pad/data.bin'
  ]);
});

test('models from another tag, or unpacked with the voice file, fail it', async () => {
  stamp('models-other', ['models.tar', 'pocket-tts.tar', 'voice-testing-only.tar']);
  assert.deepEqual(await check(), [
    'the models are from models-other, not models-test',
    'the models include voice-testing-only.tar',
    'the models were unpacked from models.tar, pocket-tts.tar, voice-testing-only.tar, not models.tar, pocket-tts.tar'
  ]);
});

test('models with no RELEASE.json, and a missing piece, fail it', async () => {
  rmSync(join(server, MODELS, 'RELEASE.json'));
  rmSync(join(server, 'bin', 'uuli-read-scan'));
  assert.deepEqual(await check(), [
    `missing: ${MODELS}/RELEASE.json`,
    'missing: bin/uuli-read-scan'
  ]);
});

test(
  'the app needs Node, the shell and the version asked for',
  { skip: process.platform !== 'darwin' },
  () => {
    const app = join(work, 'Uuli.app');
    const plist = (version: string) =>
      writeFileSync(
        join(app, 'Contents', 'Info.plist'),
        `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict>` +
          `<key>CFBundleExecutable</key><string>uuli</string>` +
          `<key>CFBundleShortVersionString</key><string>${version}</string></dict></plist>\n`
      );
    assert.deepEqual(checkApp(app), ['missing: Contents/Info.plist']);
    plist('0.0.2');
    assert.deepEqual(checkApp(app, '0.0.3'), [
      'missing: Contents/MacOS/node',
      'missing: Contents/MacOS/uuli',
      'Info.plist says 0.0.2, not 0.0.3'
    ]);
    mkdirSync(join(app, 'Contents', 'MacOS'));
    writeFileSync(join(app, 'Contents', 'MacOS', 'node'), 'x');
    writeFileSync(join(app, 'Contents', 'MacOS', 'uuli'), 'x');
    assert.deepEqual(checkApp(app, '0.0.2'), []);
    writeFileSync(join(app, 'Contents', 'MacOS', 'uuli.dSYM'), 'x');
    assert.deepEqual(checkApp(app), ['private build symbols: Contents/MacOS/uuli.dSYM']);
  }
);

test('voice intent downloads and local experiments stay out of the installer', async () => {
  for (const dir of [MODELS + '/uuli/decima', 'node_modules/@uuli/models/dev-assets']) {
    put(dir + '/encoder.onnx');
    assert.ok((await check()).includes('Unexpected local model data: ' + dir));
  }
});

test('the preview inspector is required', async () => {
  rmSync(join(server, 'bin/uuli-preview-inspect'));
  assert.match((await check()).join(' '), /uuli-preview-inspect/);
});

test('portable OCR stages only the English fast data and the matching LSTM core', () => {
  const lang = '@tesseract.js-data/eng';
  assert.ok(stagesOcrFile(lang, '4.0.0_best_int'));
  assert.ok(stagesOcrFile(lang, join('4.0.0_best_int', 'eng.traineddata.gz')));
  assert.ok(!stagesOcrFile(lang, '4.0.0'));
  assert.ok(stagesOcrFile('tesseract.js-core', 'LICENSE'));
  assert.ok(stagesOcrFile('tesseract.js-core', 'tesseract-core-lstm.js'));
  assert.ok(stagesOcrFile('tesseract.js-core', 'tesseract-core-lstm.wasm'));
  assert.ok(!stagesOcrFile('tesseract.js-core', 'tesseract-core-lstm.wasm.js'));
});
