// `npm run shell`: the window on a core that already runs, so the shell starts no Node of its
// own. UULI_SERVER_URL picks the core; unset or empty, it is vite dev on 127.0.0.1:4600. A
// script rather than `VAR=value tauri dev` because npm runs scripts in cmd.exe on Windows.
// Arguments after `--` go to `tauri dev`.
//
// The window signs in with the key that core made and kept in its data folder (`sign-in-key`,
// apps/core/src/lib/server/sign-in.ts), passed to the shell as UULI_KEY. Start the core first; a
// core started again has a new key, so start the shell again too.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join } from 'node:path';

const cli = createRequire(import.meta.url).resolve('@tauri-apps/cli/tauri.js');

/** The dev core's data folder: UULI_HOME, else "Uuli (dev)" where `dataDir` (@uuli/platform) puts it. */
function devHome(): string {
  if (process.env.UULI_HOME) return process.env.UULI_HOME;
  const name = 'Uuli (dev)';
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Application Support', name);
  if (process.platform === 'win32')
    return join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), name);
  return join(process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), name);
}

let key = '';
try {
  key = readFileSync(join(devHome(), 'sign-in-key'), 'utf8').trim();
} catch {
  console.error(
    `shell: no sign-in key in ${devHome()}. Start the core first: npm run dev -w @uuli/core`
  );
}

const env = {
  ...process.env,
  UULI_SERVER_URL: process.env.UULI_SERVER_URL || 'http://127.0.0.1:4600',
  UULI_KEY: key
};

const tauri = spawn(process.execPath, [cli, 'dev', ...process.argv.slice(2)], {
  env,
  stdio: 'inherit'
});
tauri.on('exit', (code, signal) => {
  // Ended by a signal: end this script the same way, so npm reports it as such.
  if (signal) process.kill(process.pid, signal);
  else process.exit(code ?? 1);
});
