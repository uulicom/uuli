import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { windowsStandaloneCodex } from '../src/tools.ts';
import { combinePath } from '../src/path-list.ts';

test(
  'Codex installed after startup is available only to normal Windows searches',
  { skip: process.platform !== 'win32' },
  (t) => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'Codex install ')));
    t.after(() => rmSync(home, { recursive: true, force: true }));
    const local = join(home, 'AppData', 'Local');
    const env = { USERPROFILE: home, LOCALAPPDATA: local };
    const dirs = combinePath('win32', '', home, env);
    const bin = join(local, 'Programs', 'OpenAI', 'Codex', 'bin');
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, 'codex.cmd'), 'fixture');
    assert.equal(windowsStandaloneCodex(dirs, env), null);
    const file = join(bin, 'codex.exe');
    writeFileSync(file, 'fixture');
    assert.equal(windowsStandaloneCodex(dirs, env), file);
    assert.equal(windowsStandaloneCodex(dirs, { USERPROFILE: home }), file);
    assert.equal(windowsStandaloneCodex([], env), null);
    assert.equal(windowsStandaloneCodex(dirs, { ...env, UULI_SANDBOX: '1' }), null);
    assert.equal(windowsStandaloneCodex(dirs, { ...env, LOCALAPPDATA: 'relative' }), null);
    rmSync(file);
    assert.equal(windowsStandaloneCodex(dirs, env), null);
  }
);
