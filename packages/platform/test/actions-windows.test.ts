// The Windows actions against the real system, with throwaway names and temp
// files only. Nothing here opens, focuses or plays anything (hard rule 4).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  existsSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  filesInUse,
  frontApp,
  frontWindowTitle,
  isUnavailable,
  lockedFiles,
  os,
  powershellJson,
  restoreFromTrash,
  speakToFile,
  systemVoices,
  trashFiles,
  windowsPdfPreview
} from '../src/index.ts';
import { shellPath } from '../src/actions/open-windows.ts';
import { openArgs } from '../src/actions/open.ts';
import { binRecord } from '../src/actions/files-windows.ts';
// The Credential Manager itself: through `index.ts` a test, being sandboxed, gets the store kept in memory.
import { deleteSecret, readSecret, saveSecret } from '../src/actions/secrets-windows.ts';
// The account's name likewise: through `index.ts` a sandbox answers unavailable.
import { accountFullName } from '../src/actions/account-windows.ts';
import { windowApp, windowImage, windowTitle } from '../src/actions/front-windows.ts';

const skip = os === 'win32' ? false : 'Windows only';

test(
  'a secret is saved, replaced, read back and deleted in the Credential Manager',
  { skip },
  async () => {
    const id = { service: `ai.uuli.test-${randomBytes(6).toString('hex')}`, account: 'nobody' };
    try {
      assert.equal(await readSecret(id), null);
      assert.equal(await saveSecret({ ...id, label: 'Uuli: test' }, 'first value'), true);
      assert.equal(await readSecret(id), 'first value');
      // Replaced, not added beside, and any text survives the trip.
      assert.equal(await saveSecret({ ...id, label: 'Uuli: test' }, 'zweite Stimme, café ✓'), true);
      assert.equal(await readSecret(id), 'zweite Stimme, café ✓');
      // Another account under the same service is another secret.
      assert.equal(await readSecret({ ...id, account: 'somebody' }), null);
      assert.equal(await deleteSecret(id), true);
      assert.equal(await readSecret(id), null);
      assert.equal(await deleteSecret(id), false);
    } finally {
      await deleteSecret(id);
    }
  }
);

// Explorer is never started here: it would open a window. Only its command line is checked.
test('the native shell gets the whole path even with commas and spaces', () => {
  const cases = [
    [String.raw`C:\Users\ana\My Files\a,b.txt`, String.raw`C:\Users\ana\My Files\a,b.txt`],
    ['C:/Users/ana/notes.md', String.raw`C:\Users\ana\notes.md`],
    [String.raw`\\server\share\a.txt`, String.raw`\\server\share\a.txt`],
    [String.raw`C:\Users\ana\Folder\\`, 'C:\\Users\\ana\\Folder\\']
  ];
  for (const [path, args] of cases) assert.equal(shellPath(path), args, path);
});

test('showing a file in its folder refuses anything but a full path', () => {
  const bad = ['notes.md', String.raw`..\notes.md`, String.raw`/select,C:\x`, String.raw`\x`];
  for (const path of [...bad, 'C:notes.md', '']) assert.equal(shellPath(path), null, path);
});

test('opening a file or link quotes it whole for Explorer, even with a comma and no space', () => {
  const cases = [
    [String.raw`C:\Users\ana\a,b.txt`, String.raw`"C:\Users\ana\a,b.txt"`],
    [String.raw`C:\Users\ana\My Files\notes.md`, String.raw`"C:\Users\ana\My Files\notes.md"`],
    [String.raw`C:\Users\ana\Folder\\`, String.raw`"C:\Users\ana\Folder"`],
    ['https://example.com/a,b', '"https://example.com/a,b"']
  ];
  for (const [target, args] of cases) assert.equal(openArgs(target), args, target);
});

test('opening refuses a switch for Explorer and anything that could break out of the quotes', () => {
  for (const target of ['/select,C:\\x', '/n', 'C:\\a"b.txt', 'C:\\a\0b.txt'])
    assert.equal(openArgs(target), null, target);
});

test(
  'the system voice lists its voices and speaks into a 24 kHz 16-bit WAV, playing nothing',
  { skip },
  async (t) => {
    const voices = await systemVoices();
    assert.ok(!isUnavailable(voices));
    t.diagnostic(`voices: ${voices.map((v) => `${v.name} (${v.lang})`).join(', ')}`);
    assert.ok(voices.length > 0, 'Windows ships at least one desktop voice per language');
    for (const v of voices) assert.match(v.lang, /^[a-z]{2}_[A-Z]{2}$/);
    const dir = mkdtempSync(join(tmpdir(), 'uuli-voice-test-'));
    try {
      const textFile = join(dir, 'words.txt');
      const wavFile = join(dir, 'voice é.wav');
      writeFileSync(textFile, 'Good morning. Café at nine.');
      assert.equal(await speakToFile({ voice: voices[0].name, textFile, wavFile }), true);
      const wav = readFileSync(wavFile);
      assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
      assert.equal(wav.toString('ascii', 8, 12), 'WAVE');
      assert.equal(wav.readUInt16LE(22), 1, 'mono');
      assert.equal(wav.readUInt32LE(24), 24_000, 'sample rate');
      assert.equal(wav.readUInt16LE(34), 16, 'bits per sample');
      // Over half a second of sound: 24,000 samples a second, two bytes each.
      assert.ok(wav.length > 24_000, `${wav.length} bytes`);
      assert.equal(await speakToFile({ voice: 'No Such Voice', textFile, wavFile }), false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
);

// The desktop's own window, which Explorer always has open: a window to ask about that this test
// neither makes nor brings forward.
async function desktopWindow(): Promise<unknown> {
  const koffi = (await import('koffi')).default;
  const findWindow = koffi
    .load('user32.dll')
    .func('void * __stdcall FindWindowW(str16 cls, str16 title)');
  return findWindow('Progman', null);
}

test(
  "the account's name is the display name Windows gives the signed-in user",
  { skip },
  async () => {
    const ours = await accountFullName();
    // .NET's own answer, through another road than ours: PowerShell and the directory services.
    const windows = await powershellJson(
      `Add-Type -AssemblyName System.DirectoryServices.AccountManagement
     $name = [System.DirectoryServices.AccountManagement.UserPrincipal]::Current.DisplayName
     ConvertTo-Json -InputObject ([string]$name)`,
      30_000
    );
    assert.equal(typeof windows, 'string', 'Windows gave a name, or none');
    // Compared, never printed: it is a real person's name.
    assert.ok(ours === windows, 'the name differs from the one Windows gives');
  }
);

test('a window is known by its program, its app name and its title', { skip }, async () => {
  const desktop = await desktopWindow();
  assert.ok(desktop, 'the desktop window');
  assert.match((await windowImage(desktop)) ?? '', /\\explorer\.exe$/i);
  // The name comes from the program's version details, not its file name.
  const app = await windowApp(desktop);
  assert.ok(app && app.toLowerCase() !== 'explorer', String(app));
  assert.equal(await windowTitle(desktop), 'Program Manager');
});

test(
  'the app in front answers a name or null; its window title is null without the yes',
  { skip },
  async () => {
    const app = await frontApp();
    assert.ok(app === null || (typeof app === 'string' && app.length > 0), String(app));
    assert.equal(await frontWindowTitle({ allowedOnWindows: false }), null);
    // With the yes, the real window manager answers a title or, with no window in front, null.
    const title = await frontWindowTitle({ allowedOnWindows: true });
    assert.ok(title === null || (typeof title === 'string' && title.length > 0), String(title));
  }
);

/** A temp folder holding one fictional file, removed after `fn` whatever happens. */
async function withFile(fn: (file: string, body: Buffer) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'uuli-files-test-'));
  const file = join(dir, 'fictional plan \u00e9, v2.txt');
  const body = Buffer.from(`A fictional plan for a test. ${randomBytes(8).toString('hex')}\n`);
  writeFileSync(file, body);
  try {
    await fn(file, body);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Empties what a test put in the Recycle Bin: its own fixture, never anything of the user's. */
function forget(trashed: string | null | undefined) {
  if (!trashed) return;
  rmSync(trashed, { force: true });
  const record = binRecord(trashed);
  if (record) rmSync(record, { force: true });
}

test('a file goes to the Recycle Bin and Undo puts it back byte for byte', { skip }, async () => {
  await withFile(async (file, body) => {
    const landed = await trashFiles([file]);
    assert.ok(!isUnavailable(landed));
    const trashed = landed[0];
    try {
      assert.ok(trashed, 'it landed somewhere');
      assert.match(trashed, /\\\$Recycle\.Bin\\[^\\]+\\\$R[^\\]+\.txt$/i);
      assert.ok(!existsSync(file), 'it left its folder');
      assert.ok(existsSync(trashed), 'it sits in the Recycle Bin');
      assert.ok(existsSync(binRecord(trashed)!), 'the bin knows where it came from');
      restoreFromTrash(trashed, file);
      assert.ok(readFileSync(file).equals(body), 'back, byte for byte');
      assert.ok(!existsSync(trashed));
      assert.ok(!existsSync(binRecord(trashed)!), 'the bin no longer lists it');
    } finally {
      forget(trashed);
    }
  });
});

// A network path has no Recycle Bin: Windows would delete the file for good, so Uuli leaves it.
const unc = (path: string) => `\\\\localhost\\${path.replace(/^([a-z]):/i, '$1$$')}`;

test(
  'a file that cannot be recycled stays where it is, never deleted for good',
  { skip },
  async (t) => {
    await withFile(async (file, body) => {
      if (!existsSync(unc(file)))
        return t.skip(String.raw`this PC does not share its drive as \\localhost\C$`);
      const landed = await trashFiles([unc(file)]);
      try {
        assert.deepEqual(landed, [null]);
        assert.ok(readFileSync(file).equals(body), 'still there, unchanged');
      } finally {
        if (!isUnavailable(landed)) forget(landed[0]);
      }
    });
  }
);

test('a file is in use while another program holds it open, and not after', { skip }, async () => {
  await withFile(async (file) => {
    const missing = join(file, '..', 'missing.txt');
    const fd = openSync(file, 'r');
    try {
      assert.deepEqual(await filesInUse([file, missing]), new Set([file]));
    } finally {
      closeSync(fd);
    }
    assert.deepEqual(await filesInUse([file, missing]), new Set());
  });
});

test('a read-only file counts as locked, and a writable one does not', { skip }, async () => {
  await withFile(async (file) => {
    assert.deepEqual(await lockedFiles([file]), new Set());
    chmodSync(file, 0o444);
    try {
      assert.deepEqual(await lockedFiles([file, join(file, '..', 'missing.txt')]), new Set([file]));
    } finally {
      chmodSync(file, 0o666);
    }
  });
});

test('only a $R file in a Recycle Bin has a bin record beside it', () => {
  assert.equal(
    binRecord(String.raw`C:\$Recycle.Bin\S-1-5-21-1\$RAB12CD.txt`),
    String.raw`C:\$Recycle.Bin\S-1-5-21-1\$IAB12CD.txt`
  );
  for (const other of [
    String.raw`C:\Users\ana\$RAB12CD.txt`,
    String.raw`C:\$Recycle.Bin\S-1-5-21-1\notes.txt`,
    String.raw`C:\Users\ana\Downloads\a.txt`
  ])
    assert.equal(binRecord(other), null, other);
});

test(
  'a single PDF page is rasterized locally into a bounded PNG on Windows',
  { skip },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'uuli pdf-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const path = join(dir, 'Résumé, #1.pdf');
    // A blank page with no external references. Build the offsets instead of
    // relying on a particular document toolkit in the platform package.
    let pdf = '%PDF-1.4\n';
    const offsets = ['0000000000 65535 f '];
    for (const body of [
      '/Type /Catalog /Pages 2 0 R',
      '/Type /Pages /Kids [3 0 R] /Count 1',
      '/Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Resources << >>'
    ]) {
      const id = offsets.length;
      offsets.push(String(pdf.length).padStart(10, '0') + ' 00000 n ');
      pdf += id + ' 0 obj\n<< ' + body + ' >>\nendobj\n';
    }
    const start = pdf.length;
    pdf += 'xref\n0 4\n' + offsets.join('\n') + '\ntrailer\n<< /Size 4 /Root 1 0 R >>\n';
    writeFileSync(path, pdf + 'startxref\n' + start + '\n%%EOF\n');
    const png = await windowsPdfPreview(path);
    assert.ok(png);
    assert.equal(png.toString('hex', 0, 8), '89504e470d0a1a0a');
    assert.equal(png.readUInt32BE(16), 1200);
    assert.equal(png.readUInt32BE(20), 1600);
  }
);
