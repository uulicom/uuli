// A stand-in for the user's AI, so a test sees exactly what Uuli sends and no AI is called. It
// installs a runner with `useCliRunner` that records each prompt and hands it to a small Node
// script, which answers with `answer`, a JavaScript expression over `input` (the prompt) with
// `fs` in scope. The script is its own process, so an answer may wait on a file, exit with an
// error or be killed, as the real app can. The login folder is empty, so even the real CLI could
// not answer.
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { useCliRunner, type CliOut, type CliRun } from '../src/lib/server/ai/run.ts';
// A file that installs this runner can see a Codex argv, so it never reads this Mac's /etc/codex.
import { isProbe, PROBE_ANSWER } from './fake-cli.ts';
import './no-codex-system-files.ts';

export function standInAgent(
  dir: string,
  answer: string
): { agent: { cli: 'claude'; profileDir: string }; sent: () => string[] } {
  const script = join(dir, 'stand-in-claude.cjs');
  mkdirSync(dir, { recursive: true });
  // Claude's last line when it answers with a schema.
  writeFileSync(
    script,
    `const fs = require('node:fs');
const input = fs.readFileSync(0, 'utf8');
process.stdout.write(JSON.stringify({ type: 'result', structured_output: (${answer}) }) + '\\n');
`
  );
  const sent: string[] = [];
  useCliRunner(async (run) => {
    if (isProbe(run)) return PROBE_ANSWER;
    sent.push(run.input);
    return answerWith(script, run);
  });
  const profileDir = join(dir, 'stand-in-login');
  mkdirSync(profileDir, { recursive: true });
  return { agent: { cli: 'claude', profileDir }, sent: () => [...sent] };
}

function answerWith(script: string, run: CliRun): Promise<CliOut> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script], { stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d: Buffer) => (stdout += d.toString()));
    child.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
    child.on('error', reject);
    child.on('close', (code) => {
      if (run.onLine) for (const line of stdout.split('\n')) if (line.trim()) run.onLine(line);
      resolve({ code, stdout, stderr, timedOut: false });
    });
    child.stdin.end(run.input);
  });
}
