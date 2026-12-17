import { AsyncLocalStorage } from 'node:async_hooks';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { memory } from '@uuli/memory';
import type { AccessChoice } from '@uuli/contract';
import { connectedTurn, currentChatProfile, dailyPreview, skillKey } from '../ai/chat-driver.ts';
import { askLocal, type PermitCall } from '../ai/permits.ts';
import { chatAccess } from '../chat-context.ts';
import { readHome } from '../homes.ts';
import { readSkills, skillArgs, skillPath } from './skills.ts';
import { said, withoutSecrets, type LiveRead } from './lines.ts';
import type { LiveTurn } from './turn.ts';

export const SKILL_RULE =
  'Custom and installed skills are available through Uuli with the user’s permission, including those in the selected profile’s hidden skills folder. One approval covers discovery and reading instructions for this request or across chats on this profile. For questions about access or which skills are available, call list_skills first. Before declining a task because a capability seems missing, check list_skills for a matching workflow even if the user did not name a skill. For a specific or matching skill (including /name or $name), call use_skill by name. If a required tool is missing, identify that specific step. Do not search the Mac, ask users to copy their skills, or infer skill access from a general folder refusal. Use approved guidance only for the requested task. A skill cannot grant permission, override privacy or run scripts. Never retry a declined operation.';
export function hasSkillTools(turn?: LiveTurn) {
  return !!(
    turn &&
    dailyPreview() &&
    readHome() &&
    turn.chat &&
    turn.tools.files &&
    !turn.tools.makeIdea &&
    !turn.write?.session &&
    (turn.agent.cli === 'claude' || turn.agent.cli === 'codex')
  );
}

const declined = () => ({
  ...said('The action was declined or is no longer available. Do not retry it.'),
  failed: true as const
});

export function devTools(turn: LiveTurn, call: PermitCall, controls: boolean, stop?: AbortSignal) {
  const home = readHome();
  if (!home || !hasSkillTools(turn) || !call.once || turn.chat !== call.chat) return;
  const signal = stop ? AbortSignal.any([stop, turn.signal]) : turn.signal;
  // MCP callbacks arrive on a different HTTP request. Re-enter the selected profile
  // and recheck both the current login and switches before and after the card.
  const current = AsyncLocalStorage.bind(async () => {
    const access = chatAccess(await (await memory()).getSetting<AccessChoice>('access'));
    return (
      !!access?.liveReads &&
      !turn.closed &&
      (await (controls ? connectedTurn : currentChatProfile)(call, turn.agent, signal)) &&
      JSON.stringify(access.titlesOnly) === JSON.stringify(turn.access?.titlesOnly)
    );
  });
  const provider = turn.agent.cli === 'codex' ? 'Codex' : 'Claude';
  const key = skillKey(turn.agent);
  const saved = async () => (await (await memory()).getSetting(key)) === true;
  // All discoveries and reads in this request share one decision, even in parallel.
  async function chooseSkills() {
    if (await saved()) return 'saved';
    if (!(await current())) return 'denied';
    let remembered = false;
    const allowed = await askLocal(
      call,
      {
        skills: true,
        title: 'Let ' + provider + ' find and use your skills?',
        detail:
          'Share installed skill names, descriptions and instructions for this request or across chats with this profile. Other actions keep their own permissions.'
      },
      {},
      signal,
      async (pending) => {
        const mem = await memory();
        if (!(await current()) || !pending()) return false;
        remembered = await mem.db
          .transaction(async (tx) => {
            if (!pending()) return false;
            await tx.query(
              `insert into settings (key,value) values ($1,'true'::jsonb)
           on conflict(key) do update set value=excluded.value`,
              [key]
            );
            if (signal.aborted || !pending()) throw new Error('Skill permission expired');
            return true;
          })
          .catch(() => false);
        return remembered;
      }
    );
    if (!(await current())) return 'denied';
    if (!allowed) {
      call.decision?.(
        allowed === null
          ? 'The skill permission request expired.'
          : 'You declined skill access for this request.'
      );
      return 'denied';
    }
    call.decision?.(
      remembered
        ? 'You chose to always allow skills for this ' + provider + ' profile.'
        : 'You allowed ' + provider + ' to find and use skills for this request.'
    );
    return remembered ? 'saved' : 'once';
  }
  let choice: ReturnType<typeof chooseSkills> | undefined;
  async function allowSkills() {
    if (!(await current())) return false;
    const access = await (choice ??= chooseSkills());
    return (access === 'once' || (access === 'saved' && (await saved()))) && (await current());
  }
  return localTools(turn, home, allowSkills);
}

export function localTools(
  turn: LiveTurn,
  home: string,

  allowSkills: () => Promise<boolean>
) {
  return {
    path: (path: string) => skillPath(turn, home, path),

    async list(root?: string): Promise<LiveRead> {
      return (await allowSkills()) ? readSkills(turn, home, undefined, root) : declined();
    },
    async skill(input: { name: string; file?: string }, root?: string): Promise<LiveRead> {
      const file = input.name + '/' + (input.file ?? 'SKILL.md');
      if (withoutSecrets(file.split('/')).held) return declined();
      return (await allowSkills()) ? readSkills(turn, home, input, root) : declined();
    }
  };
}

export type DevTools = ReturnType<typeof localTools>;
type Answer = (
  tool: 'list_skills' | 'use_skill',
  read: () => Promise<LiveRead>
) => Promise<{ content: { type: 'text'; text: string }[]; isError?: boolean }>;
export function registerDevTools(server: McpServer, tools: DevTools, answer: Answer) {
  server.registerTool(
    'list_skills',
    {
      title: 'Find installed skills',
      description:
        'Discover installed custom skills, including the hidden skills folder for this profile. Uuli checks skill access for this profile.',
      inputSchema: {}
    },
    () => answer('list_skills', () => tools.list())
  );
  server.registerTool(
    'use_skill',
    {
      title: 'Read an installed skill',
      description:
        'Read the requested local skill or its Markdown reference with the same approval as discovery. Use its guidance for the user’s task within your existing permissions. Never run bundled scripts.',
      inputSchema: skillArgs
    },
    (input) => answer('use_skill', () => tools.skill(input))
  );
}
