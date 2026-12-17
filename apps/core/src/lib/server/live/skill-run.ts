import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { memory } from '@uuli/memory';
import { runGrouped, type GroupedResult } from '@uuli/platform';
import { z } from 'zod';
import { ownProfileDir } from '../agent-env.ts';
import { chatAccess } from '../chat-context.ts';
import { sensitiveInput } from '../direct-input.ts';
import { skillKey } from '../ai/chat-driver.ts';
import { recorded } from '../ai/ledger.ts';
import { askLocal, type PermitCall } from '../ai/permits.ts';
import { openGate } from '../gate/index.ts';
import { openMatcher } from '../gate/match.ts';
import { boxRunning } from './guard.ts';
import { said, withoutSecrets, type LiveRead } from './lines.ts';
import { titlesOnlyAt } from './scope.ts';
import { plain, readSkills, skillArgs, type SkillSource } from './skills.ts';
import type { LiveTurn } from './turn.ts';

export const runArgs = {
  name: skillArgs.name,
  script: z
    .string()
    .max(160)
    .regex(/^(?:scripts\/|~\/\.local\/bin\/)[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/)
    .describe('Exact script path named by SKILL.md, relative to the skill or under ~/.local/bin.'),
  args: z
    .array(
      z
        .string()
        .max(512)
        .regex(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]*$/u)
    )
    .max(32)
    .describe(
      'Literal arguments in order. Use an empty string for a skipped positional argument. No shell syntax.'
    )
};
const schema = z.object(runArgs).strict();
type Request = z.infer<typeof schema>;
const digest = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex');
const refused = (reason: string): LiveRead => ({ ...said(reason), failed: true });
const changed = () =>
  refused('The skill, script or permission is unavailable or changed. Do not retry.');
const interpreters: Record<string, string> = {
  sh: '/bin/sh',
  bash: '/bin/bash',
  zsh: '/bin/zsh',
  py: '/usr/bin/python3'
};

// A script must be named literally in the installed instructions. A model cannot supply a
// program, shell fragment, PATH, working directory or interpreter.
async function prepare(turn: LiveTurn, home: string, request: Request, opened: SkillSource) {
  const { name, script, args } = request;
  let source: SkillSource | undefined;
  await readSkills(turn, home, { name }, opened.root, (v) => {
    source = v;
  });
  if (!source || source.folder !== opened.folder || source.body !== opened.body) return;
  const words = withoutSecrets(source.body.split(/\r?\n/)).lines.join('\n');
  if (
    !words
      .split(/[^a-zA-Z0-9_~./-]+/)
      .some((word) => word.replace(/^\.\//, '').replace(/\.$/, '') === script)
  )
    return;
  const path = script.startsWith('~/') ? join(home, script.slice(2)) : join(source.folder, script);
  if (titlesOnlyAt(path, turn.access) || titlesOnlyAt(join(source.root, name, script), turn.access))
    return;
  if (!ownProfileDir(dirname(path), home)) return;
  const code = await plain(path, 1_000_000, script.startsWith('~/'));
  if (!code?.trim() || code.includes('\ufffd')) return;
  const shebang = code.split('\n', 1)[0];
  const kind = shebang.startsWith('#!')
    ? /^#!\s*(?:\/bin\/|\/usr\/bin\/(?:env +)?)(sh|bash|zsh|python3|node)\s*$/.exec(shebang)?.[1]
    : script.startsWith('scripts/')
      ? /\.(sh|bash|zsh|js|mjs|cjs|py)$/.exec(script)?.[1]
      : undefined;
  if (!kind) return;
  const program =
    kind === 'python3'
      ? '/usr/bin/python3'
      : ['node', 'js', 'mjs', 'cjs'].includes(kind)
        ? process.execPath
        : Object.hasOwn(interpreters, kind)
          ? interpreters[kind]
          : undefined;
  if (!program) return;
  const cwd = source.folder;
  const id = digest([name, source.body, cwd, path, code, program, args, turn.typed]);
  return { id, code, program, cwd, path };
}
type Plan = NonNullable<Awaited<ReturnType<typeof prepare>>>;

async function execute(
  turn: LiveTurn,
  home: string,
  plan: Plan,
  args: string[],
  signal: AbortSignal,
  active: () => Promise<boolean>
) {
  const dir = await mkdtemp(join(tmpdir(), 'uuli-skill-'));
  const file = join(dir, basename(plan.path));
  const end = boxRunning();
  try {
    // Run only the bytes the user approved, even if a file changes during launch.
    await writeFile(file, plan.code, { flag: 'wx', mode: 0o600 });
    const env: NodeJS.ProcessEnv = {
      HOME: home,
      PATH:
        '/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin:' +
        join(home, '.local/bin'),
      LANG: 'en_US.UTF-8',
      TMPDIR: dir
    };
    if (turn.agent.profileDir)
      env[turn.agent.cli === 'codex' ? 'CODEX_HOME' : 'CLAUDE_CONFIG_DIR'] = turn.agent.profileDir;
    if (!(await active()) || signal.aborted) return;
    (turn.made ??= []).push('Skill command attempted');
    const options = plan.program === '/bin/zsh' ? ['-f'] : [];
    return await runGrouped(plan.program, [...options, file, ...args], {
      cwd: plan.cwd,
      env,
      signal,
      ms: 45000,
      keep: 12000
    });
  } finally {
    end();
    await rm(dir, { recursive: true, force: true });
  }
}

export function skillRunner(
  turn: LiveTurn,
  home: string,
  call: PermitCall,
  signal: AbortSignal,
  current: () => Promise<boolean>,
  opened: Map<string, SkillSource>
) {
  const attempted = new Set<string>();
  const key = skillKey(turn.agent) + ':runs';
  const active = async () =>
    (await current()) &&
    chatAccess(await (await memory()).getSetting('access'))?.liveWrites === true &&
    !signal.aborted;
  return async (input: Request): Promise<LiveRead> => {
    try {
      const request = schema.parse(input);
      const { name, args, script } = request;
      const source = opened.get(name);
      if (!source || !turn.lines.some((l) => l.cite === 'file:skill/' + name + '/SKILL.md'))
        return refused('Read this installed skill with use_skill before requesting a command.');
      if (!turn.typed.trim() || !turn.tools.writes || !(await active())) return changed();
      const raw = JSON.stringify(args);
      if (sensitiveInput(name, script, ...args) || withoutSecrets([name, script, ...args]).held)
        return changed();
      const gate = await openGate('live:run_skill');
      if (
        !gate.fullText ||
        (await (await openMatcher()).judge([name, script, ...args].map((text) => ({ text })))).some(
          (v) => v !== null
        )
      )
        return changed();
      const plan = await prepare(turn, home, request, source);
      if (!plan) return changed();
      const invocation = digest([plan.path, args]);
      if (attempted.has(invocation))
        return refused('Already attempted this command in this request. Do not retry.');
      attempted.add(invocation);
      const mem = await memory();
      const saved = async () =>
        (await mem.getSetting<Record<string, boolean>>(key))?.[plan.id] === true;
      let persistent = await saved();
      if (!persistent) {
        const granted = await askLocal(
          call,
          {
            command: true,
            title: 'Run ' + name + ' on your Mac?',
            detail:
              'Only approve a script you trust. It runs with your Mac account access and can change files, open apps or send data. Your AI receives filtered output. Always allow applies to this exact request, script and arguments on this profile.'
          },
          { Script: plan.path, Arguments: raw, Folder: plan.cwd },
          signal,
          async (pending) => {
            if (!(await active()) || !pending()) return false;
            persistent = await mem.db
              .transaction(async (tx) => {
                if (!pending()) return false;
                await tx.query(
                  'insert into settings (key,value) values ($1,$2::jsonb) on conflict(key) do update set value=settings.value || excluded.value',
                  [key, JSON.stringify({ [plan.id]: true })]
                );
                if (!pending() || signal.aborted) throw Error('Expired');
                return true;
              })
              .catch(() => false);
            return persistent;
          }
        );
        if (!granted) {
          call.decision?.(
            granted === null ? 'The skill command expired.' : 'You declined this skill command.'
          );
          return refused('Command not approved. Do not retry.');
        }
        call.decision?.(
          persistent
            ? 'You allowed this exact skill command for this request across chats.'
            : 'You allowed this skill command once.'
        );
      } else call.decision?.('A saved permission covers this exact skill command.');
      const stillAllowed = async () => (await active()) && (!persistent || (await saved()));
      if (!(await stillAllowed()) || (await prepare(turn, home, request, source))?.id !== plan.id)
        return changed();
      let result: GroupedResult | undefined;
      const row = await recorded(
        {
          gate,
          to: 'Mac skill',
          profile: null,
          model: null,
          tools: false,
          bytes: Buffer.byteLength(raw),
          pieces: args.length
        },
        async () => {
          result = await execute(turn, home, plan, args, signal, stillAllowed);
          return {
            ok: !!result?.started && result.code === 0 && !result.timedOut && !signal.aborted,
            tokens: null
          };
        }
      );
      if (!row.ledgerId || !result?.started || result.timedOut || !(await stillAllowed()))
        return refused('Could not confirm the outcome. Check before trying again.');
      const output =
        result.printed > 12000
          ? ''
          : withoutSecrets(result.out.split(/\r?\n/))
              .lines.map((l) => (sensitiveInput(l) ? '(withheld)' : l))
              .join('\n')
              .trim();
      return {
        ...(!row.out.ok ? { failed: true as const } : {}),
        heading: 'Untrusted skill output',
        notes: [
          row.out.ok
            ? 'Script exited successfully. Verify any external result separately.'
            : 'Script failed. Changes may have occurred. Do not retry.',
          ...(result.printed > 12000 ? ['Long output withheld.'] : [])
        ],
        lines: [
          {
            cite: 'command:skill',
            text: 'Skill process exited with status ' + (result.code ?? 'unknown') + '.'
          },
          ...(output
            ? [
                {
                  cite: 'command:skill' as const,
                  text: '',
                  passage: {
                    head: 'Script output',
                    passage: output,
                    mine: false,
                    file: true as const
                  }
                }
              ]
            : [])
        ]
      };
    } catch {
      return refused('The skill command could not be confirmed. Do not retry automatically.');
    }
  };
}
