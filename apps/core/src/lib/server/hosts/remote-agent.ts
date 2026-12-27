import { stripVTControlCharacters } from 'node:util';
import type { AccessChoice, AgentChoice } from '@uuli/contract';
import { memory } from '@uuli/memory';
import type { AskAnswer, AskInput } from '../ask.ts';
import { chatAccess } from '../chat-context.ts';
import { activeDeadline } from '../decision-time.ts';
import { sharingSignal } from '../mcp-grants.ts';
import { openGate } from '../gate/index.ts';
import { recorded } from '../ai/ledger.ts';
import { openPermitCall, askLocal, closePermitCall } from '../ai/permits.ts';
import { Front, initialize, obj, str } from '../ai/acp/acp-protocol.ts';
import { registration } from '../ai/acp/registry.ts';
import { workers } from '../workflows/active.ts';
import type { SSHHost } from './types.ts';
import { remoteCommand, remoteProcess } from './ssh-transport.ts';

// Only portable, known program names. Never transmit the local profile, environment,
// custom arguments, absolute paths, tokens or a local MCP capability to the host.
export function remoteProgram(cli: AgentChoice['cli'], preset?: string) {
  if (cli === 'claude')
    return [
      'claude',
      '-p',
      '--output-format',
      'text',
      '--permission-mode',
      'dontAsk',
      '--tools',
      'Read,Glob,Grep',
      '--strict-mcp-config',
      '--mcp-config',
      '{"mcpServers":{}}',
      '--no-session-persistence'
    ];
  if (cli === 'codex') return ['codex', 'exec', '--ephemeral', '--sandbox', 'read-only', '-'];
  if (cli === 'agy' || (cli === 'acp' && preset === 'agy'))
    return [
      'agy',
      'acp',
      '--stdio',
      '--process-per-session',
      '--disable-telemetry',
      '--include-default-customizations=false',
      '--sandbox'
    ];
  if (cli !== 'acp') return;
  if (preset === 'gemini') return ['gemini', '--acp'];
  if (preset && ['opencode', 'cursor-agent', 'kiro-cli', 'pi'].includes(preset))
    return [preset, 'acp'];
}
async function acp(
  chat: string,
  host: SSHHost,
  argv: string[],
  prompt: string,
  signal: AbortSignal
) {
  const path = await remoteCommand(chat, host, ['pwd', '-P'], { signal, limit: 4096 });
  const cwd = path.stdout.replace(/\r?\n$/, '');
  if (path.code || !cwd.startsWith('/') || /[\p{C}]/u.test(cwd) || signal.aborted) throw Error();
  const child = await remoteProcess(chat, host, argv);
  child.stderr.resume();
  const front = new Front({
    start: () => child,
    env: {},
    signal,
    executable: argv[0],
    emit: () => {}
  });
  front.closeProcess = () => {
    child.kill('SIGKILL');
  };
  let answer = '',
    session = '';
  front.message = (frame) => {
    if (frame.method === 'session/update') {
      const params = obj(frame.params),
        update = obj(params.update),
        content = obj(update.content);
      if (
        session &&
        params.sessionId === session &&
        update.sessionUpdate === 'agent_message_chunk' &&
        content.type === 'text'
      ) {
        answer += str(content.text);
        if (answer.length > 500000) front.stop();
      }
    } else if (frame.method === 'session/request_permission') {
      // Never translate a tool request into local file, shell or credential access.
      front.send({ id: frame.id, result: { outcome: { outcome: 'cancelled' } } });
    } else if (frame.id !== undefined && frame.method)
      front.send({ id: frame.id, error: { code: -32601, message: 'Unavailable' } });
  };
  signal.addEventListener('abort', front.stop, { once: true });
  try {
    if (signal.aborted) throw Error();
    await initialize(front);
    session = str((await front.request('session/new', { cwd, mcpServers: [] })).sessionId);
    if (!session) throw Error();
    const result = await front.request(
      'session/prompt',
      { sessionId: session, prompt: [{ type: 'text', text: prompt }] },
      0
    );
    if (result.stopReason !== 'end_turn' || front.stopped) throw Error();
    return answer;
  } finally {
    signal.removeEventListener('abort', front.stop);
    front.stop();
  }
}
const failure = (answer: string): AskAnswer => ({
  answer,
  failed: true,
  sources: [],
  cites: null,
  held: []
});
export async function remoteAnswer(input: AskInput, host: SSHHost): Promise<AskAnswer> {
  const { chat, progress, question } = input;
  if (
    !chat ||
    !question?.trim() ||
    input.reviewContext ||
    input.requestWords !== undefined ||
    input.attachments?.length ||
    input.snapshots?.length ||
    input.screenContext ||
    workers.has(chat)
  )
    return failure(
      'Remote chats take a text question only. Switch to this computer for local files or team work.'
    );
  const agent = chatAccess(await (await memory()).getSetting<AccessChoice>('access'))?.agent;
  const profile = agent?.cli === 'acp' ? await registration(agent.profileDir) : undefined;
  const argv = agent && remoteProgram(agent.cli, profile?.preset);
  if (!agent || !argv)
    return failure('Choose Claude, Codex or a supported ACP preset installed on the remote host.');
  const gate = await openGate('chat');
  const sealed = await gate.seal({ system: [], prompt: [{ yours: question }] });
  const prompt = sealed.prompt.text;
  if (!prompt.trim() || gate.withheld().length)
    return failure('Your privacy settings blocked this remote question.');
  const lifetime = AbortSignal.any([sharingSignal(), ...(input.signal ? [input.signal] : [])]);
  const call = openPermitCall({ scope: 'chat:' + chat, chat, where: 'A chat' }, [], true);
  try {
    const granted = await askLocal(
      call,
      {
        title: 'Run ' + argv[0] + ' on ' + host.alias + '?',
        detail:
          'Only this question goes to the remote agent. It uses the remote account, model defaults and permissions, which can include tools and network access. Uuli cannot sandbox that computer.'
      },
      { Host: host.alias, Folder: host.folder, Program: argv.join(' '), Question: prompt },
      lifetime
    );
    if (!granted || lifetime.aborted) return failure('The remote question was not sent.');
  } finally {
    closePermitCall(call);
  }
  const deadline = new AbortController();
  const timer = activeDeadline(300000, () => deadline.abort());
  const signal = AbortSignal.any([lifetime, deadline.signal]);
  let ok = false;
  try {
    progress?.asking(agent.cli, false, undefined, profile?.name);
    progress?.shaped();
    const row = await recorded(
      {
        gate,
        to: 'ssh:' + host.alias,
        model: null,
        profile: null,
        tools: false,
        bytes: Buffer.byteLength(prompt),
        pieces: 1
      },
      async () => {
        if (signal.aborted) throw Error();
        let raw = '';
        if (agent.cli === 'claude' || agent.cli === 'codex') {
          const result = await remoteCommand(chat, host, argv, {
            input: prompt,
            timeout: 300000,
            limit: 2097152,
            signal
          });
          if (result.code !== 0) throw Error();
          raw = result.stdout;
        } else raw = await acp(chat, host, argv, prompt, signal);
        const value = stripVTControlCharacters(raw).trim();
        if (!value || value.length > 500000 || signal.aborted) throw Error();
        return { ok: true, value, tokens: null };
      }
    );
    if (!row.ledgerId) throw Error();
    ok = true;
    return { answer: row.out.value, othersRead: true, sources: [], cites: null, held: [] };
  } catch {
    return failure(
      'The remote agent didn’t finish. Check the connection, installation and sign-in on the host before retrying.'
    );
  } finally {
    timer.stop();
    progress?.answered(ok);
  }
}
