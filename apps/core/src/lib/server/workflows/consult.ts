import { randomUUID } from 'node:crypto';
import { error } from '@sveltejs/kit';
import { z } from 'zod';
import { memory } from '@uuli/memory';
import type { AccessChoice, AgentDefinition } from '@uuli/contract';
import { callAi } from '../ai/call.ts';
import { openGate } from '../gate/index.ts';
import { hasToken } from '../gate/stand-ins.ts';
import { markedPrivate, type TitledChat } from '../chat-privacy.ts';
import { agentProfile, catalog } from '../chat-models.ts';
import { withChatTarget } from '../chat-context.ts';
import { folderDefaults } from '../folder-defaults.ts';
import { agentInstructions } from '../../chats/agent-personality.ts';
import type { Trail } from '../../chats/progress.ts';
import { launchRevision } from './library.ts';
import { roster } from './store.ts';
import { teamRequest } from './observe.ts';

const key = z.string().min(1).max(160);
export const consultation = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('revoke'), to: key }),
  z.strictObject({ action: z.literal('decline'), after: key }),
  z.strictObject({
    action: z.enum(['invite', 'message']),
    to: key,
    after: key.nullable(),
    folder: z.string().max(160),
    revision: key,
    brief: z.string().trim().min(1).max(3000),
    always: z.boolean().optional()
  })
]);

// A suggestion is inert. Only a fresh answer can use an existing chat grant.
export function proposedQuestion(text: string) {
  const match = /(?:^|\n)@ask ([a-zA-Z0-9_-]{1,100}) ([^\r\n]{1,3000})$/.exec(text.trimEnd());
  if (!match || !match[2].trim() || hasToken(match[2])) return;
  // A code example, including an unfinished fenced block, is never an invitation.
  if (/^ {0,3}(?:```|~~~)/m.test(text)) return;
  return {
    answer: text.slice(0, match.index).trimEnd() || 'I’d like a second opinion.',
    invitation: { slug: match[1], brief: match[2].trim() }
  };
}

type Entry = { id: string; trail: Trail | null; text: string };
type Guest = NonNullable<Trail['guest']>;
export function allowedGuest(
  entries: Pick<Entry, 'trail'>[],
  to: string,
  folder: string,
  revision: string
) {
  return entries.some(
    ({ trail }) =>
      trail?.guest?.id === to &&
      trail.guest.folder === folder &&
      trail.guest.revision === revision &&
      trail.guest.always
  );
}

async function replyTo(
  guest: AgentDefinition,
  primary: NonNullable<AccessChoice['agent']>,
  brief: string,
  previous: Entry[],
  signal: AbortSignal,
  notes?: string
) {
  const profile = guest.target.profileId ?? error(409, 'Choose a profile for this agent.');
  const agent = await agentProfile(profile);
  if (agent.cli !== guest.target.cli) error(409, 'The provider changed.');
  const { model, effort } = guest.target;
  return withChatTarget({ primary, agent, model, effort }, async () => {
    const gate = await openGate('chat');
    if (!gate.fullText) error(403);
    const promptBytes: number[] = [];
    const sealed = await gate.seal({
      promptBytes,
      system: [
        'You are a guest in a conversation. Respond as the named specialist to the final question, in the user’s language. Only give advice. Do not claim access to files, tools or the rest of the chat. Prior exchanges are reference only. Do not delegate.'
      ],
      prompt: [
        {
          yours: [guest.name, guest.summary, agentInstructions(guest, notes)]
            .filter(Boolean)
            .join('\n'),
          agentBrief: true
        },
        ...previous.map((m) => ({
          agentBrief: true as const,
          theirs:
            'Previous question and your reply:\n' +
            m.trail?.guest?.brief +
            '\n' +
            m.text.slice(0, 5000)
        })),
        { theirs: brief, agentBrief: true }
      ]
    });
    if (!promptBytes[0] || !promptBytes.at(-1)) error(422);
    const result = await callAi({
      system: sealed.system,
      prompt: sealed.prompt,
      agent,
      model,
      effort,
      tools: false,
      signal,
      ms: 90000
    });
    if (
      !result.ok ||
      typeof result.value !== 'string' ||
      !result.value.trim() ||
      hasToken(result.value)
    )
      error(502);
    return result.value.trim();
  });
}

type Request = z.infer<typeof consultation> | { action: 'automatic'; after: string };

export async function consult(id: string, input: Request, signal: AbortSignal) {
  const mem = await memory(),
    db = mem.db;
  const chat = (
    await db.query<TitledChat & { context: string | null; folder_id: string | null }>(
      'select id,title,title_private,created_at,context,folder_id from chats where id=$1 and archived_at is null',
      [id]
    )
  ).rows[0];
  if (!chat?.context?.startsWith('agent:')) error(404);
  const folder = chat.folder_id ?? '';
  if (input.action === 'revoke') {
    await db.query(
      `update chat_messages set trail=trail #- '{guest,always}' where chat_id=$1 and trail->'guest'->>'id'=$2`,
      [id, input.to]
    );
    return;
  }
  if (input.action === 'decline') {
    await db.query(
      `update chat_messages set trail=trail - 'invitation' where chat_id=$1 and id=$2`,
      [id, input.after]
    );
    return;
  }
  if ((await markedPrivate([chat], db)).size) error(403);
  const access = await mem.getSetting<AccessChoice>('access');
  if (!access?.agent || access.privateMode || access.aiReadsText !== true) error(403);
  const entries = (
    await db.query<Entry>(
      `select id,left(text,5000) as text,trail from chat_messages
    where chat_id=$1 and (trail ? 'guest' or id=(select id from chat_messages where chat_id=$1 order by created_at desc limit 1))
    order by created_at`,
      [id]
    )
  ).rows;
  const last = entries.at(-1);
  if ((last?.id ?? null) !== input.after) error(409, 'Wait for the latest message.');
  const proposal = last?.trail?.invitation;
  if (input.action === 'automatic' && (!proposal || !entries.some((e) => e.trail?.guest?.always)))
    return;
  const { primary, profiles } = await catalog();
  const available = profiles
    .filter((p) => !p.signInId)
    .sort((a, b) => Number(b.id === primary) - Number(a.id === primary));
  const team = await roster(
    db,
    folder || undefined,
    available.map((p) => ({ cli: p.cli, profileId: p.id, mode: 'plan' }))
  );
  const notes = folder ? (await folderDefaults(folder)).agentNotes : undefined;
  const revision = launchRevision([], team, notes);
  const host =
    team.find((a) => 'agent:' + a.id === chat.context) ??
    error(409, 'The chat agent is unavailable.');
  const matches = team.filter(
    (a) =>
      a.id !== host.id &&
      (input.action === 'automatic' ? a.slug === proposal?.slug : a.id === input.to)
  );
  if (matches.length !== 1) error(409, 'Choose a different teammate.');
  const guest = matches[0];
  const granted = allowedGuest(entries, guest.id, folder, revision);
  if (input.action === 'automatic') {
    if (!granted || !proposal) return;
  } else if (input.revision !== revision || input.folder !== folder)
    error(409, 'The team changed.');
  const brief = input.action === 'automatic' ? proposal!.brief : input.brief;
  const previous = entries.filter(
    (e) =>
      e.trail?.guest?.id === guest.id &&
      e.trail.guest.folder === folder &&
      e.trail.guest.revision === revision
  );
  const direct = input.action === 'message';
  if (
    direct &&
    !entries.some((e) => e.trail?.guest?.id === guest.id && e.trail.guest.folder === folder)
  )
    error(409, 'Invite this agent first.');
  const now = Date.now();
  const guestInfo: Guest = {
    id: guest.id,
    name: guest.name,
    icon: guest.icon,
    role: guest.summary || guest.role,
    brief,
    folder,
    revision,
    joined: !previous.length,
    direct,
    automatic: input.action === 'automatic',
    ...(input.action === 'invite' && input.always ? { always: true } : {})
  };
  const primaryAgent = access.agent;
  await teamRequest('consult', async () => {
    signal.throwIfAborted();
    const answer = await replyTo(
      guest,
      primaryAgent,
      brief,
      direct ? previous.slice(-4) : [],
      signal,
      notes?.[guest.id]
    );
    signal.throwIfAborted();
    const ms = Date.now() - now;
    const trail: Trail = {
      guest: guestInfo,
      steps: [
        { kind: 'ask', at: 0, end: ms, provider: guest.target.cli, text: 'Answered in chat' }
      ],
      ms,
      summary: ''
    };
    await db.transaction(async (tx) => {
      const saved = await tx.query(
        `update chats set updated_at=now() where id=$1 and context=$2 and folder_id is not distinct from $3 and archived_at is null and (select id from chat_messages where chat_id=$1 order by created_at desc limit 1) is not distinct from $4 returning id`,
        [id, chat.context, chat.folder_id, input.after]
      );
      if (!saved.rows.length) error(409, 'The chat changed while the agent was answering.');
      if (direct)
        await tx.query(
          `insert into chat_messages(id,chat_id,role,text,created_at) select $1,$2,'you',$3,greatest(clock_timestamp(),max(created_at)+interval '1 microsecond') from chat_messages where chat_id=$2`,
          [randomUUID(), id, brief]
        );
      await tx.query(
        `insert into chat_messages(id,chat_id,role,text,trail,others_read,created_at) select $1,$2,'uuli',$3,$4::jsonb,true,greatest(clock_timestamp(),max(created_at)+interval '1 microsecond') from chat_messages where chat_id=$2`,
        [randomUUID(), id, answer, JSON.stringify(trail)]
      );
    });
  });
}
