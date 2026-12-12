// Replays questions through real chats in two copies of the same synthetic setup.
// See tools/blind/CLAUDE.md for the fixture, login and output contract.
import { execFileSync, spawn } from 'node:child_process';
import {
  appendFileSync,
  closeSync,
  cpSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  writeFileSync
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { stopPid } from './stop-pid.ts';
import { cardReceipts, runProvenance } from './capability-artifacts.ts';

const root = resolve(import.meta.dirname, '../..');
const core = join(root, 'apps/core');
const { values } = parseArgs({
  options: {
    out: { type: 'string' },
    persona: { type: 'string' },
    questions: { type: 'string' },
    cli: { type: 'string', default: 'codex' },
    model: { type: 'string' },
    at: { type: 'string' },
    prepare: { type: 'boolean' }
  }
});
if (!values.out || !['claude', 'codex'].includes(values.cli!)) {
  throw new Error(
    'Use --out <new folder> [--persona <persona.json>] [--questions <JSON array of strings>] [--cli codex|claude] [--model <model>]'
  );
}
const out = resolve(values.out);
const fixture = join(out, 'fixture');
if (values.prepare) {
  // Use a process with its own database and in-memory Keychain for the synthetic scan.
  const { childHome } = await import('../../apps/core/scripts/child-home.ts');
  childHome(fixture);
  const { preparePersona } = await import('../../apps/core/src/lib/server/evals/persona.ts');
  const result = await preparePersona(fixture, { agent: false, now: new Date() });
  writeFileSync(
    join(out, 'reveal.json'),
    JSON.stringify({ generatedBy: result.generatedBy }, null, 2)
  );
  process.exit(0);
}

const persona = resolve(values.persona ?? join(root, 'tools/persona-env/personas/theo.json'));
const questions: unknown = JSON.parse(
  readFileSync(
    resolve(values.questions ?? join(import.meta.dirname, 'capability-questions.json')),
    'utf8'
  )
);
if (
  !Array.isArray(questions) ||
  !questions.length ||
  !questions.every((q) => typeof q === 'string' && q.trim())
)
  throw new Error('Expected a nonempty JSON array of questions.');
if (!existsSync(join(core, 'build/index.js'))) throw new Error('Build @uuli/core before running.');
const provenance = runProvenance(root, join(core, 'build'));
const clock = new Date(values.at ?? Date.now()).toISOString();
const zone = JSON.parse(readFileSync(persona, 'utf8')).zone ?? 'UTC';
const env = { ...process.env, TZ: zone, UULI_CLOCK: clock };
const preload = join(core, 'src/lib/server/evals/clock-preload.ts');
mkdirSync(dirname(out), { recursive: true });
mkdirSync(out, { mode: 0o700 }); // An existing run is never overwritten.
const runNode = (args: string[]) =>
  execFileSync(process.execPath, ['--import', preload, ...args], {
    cwd: root,
    env,
    stdio: 'inherit'
  });
runNode(['tools/persona-env/build.ts', persona, fixture]);
const accessFile = join(fixture, 'access.json');
const access = JSON.parse(readFileSync(accessFile, 'utf8'));
access.agent = {
  cli: values.cli,
  ...(values.model ? { model: values.model } : {})
};
access.agentOwnSetup = false;
access.agentTools = false;
// Match the audit's setup: a read of the synthetic Mac, with Calendar and Mail off.
access.deep.calendar = false;
access.deep.mail = false;
access.sources.calendar = false;
access.liveCalendar = false;
writeFileSync(accessFile, JSON.stringify(access, null, 2));
writeFileSync(
  join(out, 'run.json'),
  JSON.stringify(
    {
      clock,
      zone,
      ...provenance,
      persona,
      agent: access.agent,
      questions
    },
    null,
    2
  )
);
runNode([import.meta.filename, '--out', out, '--prepare']);
const snapshot = join(out, 'prepared');
for (const part of ['uuli', 'home'])
  cpSync(join(fixture, part), join(snapshot, part), { recursive: true, preserveTimestamps: true });
let failed = 0;
for (const state of ['on', 'off']) {
  const results = join(out, state);
  mkdirSync(results);
  // Restore at the original absolute paths recorded by the scanners and journal.
  if (state === 'off')
    for (const part of ['uuli', 'home'])
      cpSync(join(snapshot, part), join(fixture, part), {
        recursive: true,
        preserveTimestamps: true
      });
  const port = await freePort();
  const origin = 'http://127.0.0.1:' + port;
  const fd = openSync(join(results, 'server.log'), 'w', 0o600);
  const server = spawn(process.execPath, ['--import', preload, 'build/index.js'], {
    cwd: core,
    env: {
      ...env,
      PORT: String(port),
      HOST: '127.0.0.1',
      ORIGIN: origin,
      UULI_HOME: join(fixture, 'uuli'),
      UULI_SCAN_HOME: join(fixture, 'home'),
      UULI_APP: '',
      UULI_NO_WATCH: '1',
      UULI_AI_DEBUG_DIR: join(results, 'ai-debug')
    },
    stdio: ['ignore', fd, fd]
  });
  closeSync(fd);
  try {
    let cookie = '';
    for (let i = 0; i < 160 && !cookie; i++) {
      if (server.exitCode !== null) throw new Error('Scratch app exited. See its server.log.');
      try {
        const key = readFileSync(join(fixture, 'uuli/sign-in-key'), 'utf8').trim();
        const url = new URL('/sign-in', origin);
        url.searchParams.set('key', key);
        const res = await fetch(url, { redirect: 'manual' });
        cookie = res.headers.get('set-cookie')?.split(';')[0] ?? '';
      } catch {}
      if (!cookie) await delay(250);
    }
    if (!cookie) throw new Error('Scratch app did not become ready.');
    async function api(path: string, body?: unknown) {
      const res = await fetch(origin + path, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { cookie, origin, 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body)
      });
      if (!res.ok) throw new Error(path + ' returned ' + res.status);
      return res.json();
    }
    for (const setting of ['live-reads', 'live-writes']) {
      await api('/api/' + setting, { on: state === 'on' });
      if ((await api('/api/' + setting)).on !== (state === 'on'))
        throw new Error('Could not set ' + setting);
    }
    for (const [index, question] of questions.entries()) {
      const chat = (await api('/api/chats', {})).chat.id;
      try {
        await api('/api/chats/' + chat, { text: question });
        const { messages } = await api('/api/chats/' + chat);
        const message = messages.at(-1);
        if (message?.role !== 'uuli' || message.failed || !message.text)
          throw new Error('No completed answer');
        appendFileSync(
          join(results, 'answers.jsonl'),
          JSON.stringify({
            index,
            chat,
            question,
            answer: message.text,
            receipts: cardReceipts(messages, message)
          }) + '\n'
        );
      } catch (error) {
        failed++;
        appendFileSync(
          join(results, 'answers.jsonl'),
          JSON.stringify({ index, chat, question, error: String(error) }) + '\n'
        );
      }
      console.log(state + ' ' + (index + 1) + '/' + questions.length);
    }
  } finally {
    if (server.pid && server.exitCode === null) stopPid(server.pid);
    for (const part of ['uuli', 'home']) renameSync(join(fixture, part), join(results, part));
  }
}
console.log('Answers and tool traces:', out);
if (failed) process.exitCode = 1;

function freePort(): Promise<number> {
  return new Promise((done, fail) => {
    const socket = createServer().once('error', fail);
    socket.listen(0, '127.0.0.1', () => {
      const address = socket.address();
      if (!address || typeof address === 'string') throw new Error('No loopback port');
      socket.close(() => done(address.port));
    });
  });
}
