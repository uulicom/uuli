import { createHmac, randomBytes } from 'node:crypto';
import { basename } from 'node:path';
import { isHttpError } from '@sveltejs/kit';
import { memory } from '@uuli/memory';
import { available } from '@uuli/platform';
import type {
  Action,
  ChatSettings,
  PhoneProject,
  PhoneWorkspace,
  Result
} from '@uuli/remote-protocol';
import { z } from 'zod';
import { chatModes, faster, modes, supportsAuto } from '../../chats/models.ts';
import { projectSlug, type Project } from '../../chats/projects.ts';
import { AI_NAME } from '../../chats/progress.ts';
import { catalog } from '../chat-models.ts';
import { saveChatChoice } from '../chat-model-change.ts';
import { waiting } from '../chats.ts';
import { record } from '../diagnostics.ts';
import { projectKey } from '../folder-defaults.ts';
import { modeScope } from '../live/mode.ts';
import { changeProject, checkNewProject, projectAt, projectChange } from '../projects.ts';
import { chatUpdated } from '../watch/list-events.ts';
import { assertActive } from './ledger.ts';

const digest = z.string().regex(/^[a-f0-9]{64}$/);
export const workspaceActions = [
  z.strictObject({
    type: z.literal('workspace.read'),
    chatId: z.uuid(),
    search: z.string().max(80).optional(),
    offset: z.number().int().nonnegative().optional()
  }),
  z.strictObject({
    type: z.literal('workspace.change'),
    chatId: z.uuid(),
    revision: digest,
    change: z.discriminatedUnion('action', [
      z.strictObject({ action: z.literal('mode'), mode: z.enum(modes.map((m) => m.value)) }),
      z.strictObject({ action: z.literal('link'), id: digest }),
      z.strictObject({ action: z.literal('create'), name: z.string().max(80) })
    ])
  })
] as const;

type Catalog = Awaited<ReturnType<typeof catalog>>;
const key = randomBytes(32);
const projectInfo = ({ id, name, code }: Project): PhoneProject => ({
  id,
  name: name.slice(0, 120),
  code
});

export async function chatSettings(chat: string, c: Catalog): Promise<ChatSettings> {
  const path = await (await memory()).getSetting<string>(projectKey(chat));
  const p = path && (await projectAt(path));
  return { mode: c.choice?.mode ?? 'ask', ...(p ? { project: projectInfo(p) } : {}) };
}

// Bind review to this chat, provider, exact checkout and session without exporting local paths or session IDs.
async function review(chat: string) {
  const c = await catalog(chat);
  const profile = c.profiles.find((p) => p.id === (c.choice?.profile ?? c.primary));
  const settings = await chatSettings(chat, c);
  const scope = await modeScope(chat);
  const supported =
    profile && !profile.signInId && supportsAuto(profile.cli)
      ? chatModes(available('live-commands')).map((m) => m.value)
      : [];
  const revision = createHmac('sha256', key)
    .update(JSON.stringify([chat, c.primary, c.choice, settings, scope, supported]))
    .digest('hex');
  const summary = {
    ...settings,
    revision,
    modes: supported,
    provider:
      profile?.cli === 'acp'
        ? 'ACP'
        : profile
          ? [AI_NAME[profile.cli] ?? profile.cli, profile.label].filter(Boolean).join(' · ')
          : '',
    scope: {
      session: scope.folder && basename(scope.folder),
      project: scope.project && (settings.project?.name || basename(scope.project)),
      direct: scope.direct,
      downloads: scope.downloads
    }
  };
  return {
    summary,
    scope,
    choice: { profile: c.choice?.profile ?? c.primary, override: c.choice?.override }
  };
}

async function read(chat: string, search = '', offset = 0): Promise<PhoneWorkspace> {
  const { summary } = await review(chat);
  const { rows } = await (
    await memory()
  ).db.query<{ value: Project }>(
    "select value - 'icon' - 'repoIcon' as value from settings where key like 'project-library:%' and strpos(lower(value->>'name'), lower($1)) > 0 order by value->>'pinned' desc, lower(value->>'name'), key limit 51 offset $2",
    [search.trim(), offset]
  );
  return {
    ...summary,
    projects: rows.slice(0, 50).map(({ value }) => projectInfo(value)),
    more: rows.length > 50
  };
}

async function projectWrite(
  change: Extract<z.infer<typeof projectChange>, { action: 'create' | 'link' }>
) {
  try {
    const result = await changeProject(change);
    record('project.change', { action: change.action, ok: true });
    return result.id;
  } catch (e) {
    record('project.change', { action: change.action, ok: false });
    throw e;
  }
}

const changing = new Set<string>();
export async function workspace(
  a: Extract<Action, { type: 'workspace.read' | 'workspace.change' }>,
  active: () => boolean,
  visible: (ids: string[]) => Promise<Set<string>>
): Promise<Result> {
  const chat = a.chatId;
  if (a.type === 'workspace.read') return { workspace: await read(chat, a.search, a.offset) };
  if (changing.has(chat))
    return { issue: 'Another change is in progress. Reopen this panel to try again.' };
  changing.add(chat);
  let created = false;
  try {
    const { summary, scope, choice } = await review(chat);
    const change = a.change;
    if (summary.revision !== a.revision)
      return { issue: 'This chat changed. Reopen this panel to review the latest settings.' };
    const check = async () => {
      if (!(await visible([chat])).has(chat)) throw Error();
      await assertActive(active);
    };
    await check();
    if (waiting(chat).thinking) return { issue: 'Wait for this reply to finish, then try again.' };
    if (change.action === 'mode') {
      if (!summary.modes.includes(change.mode))
        return { issue: 'Choose a provider that supports this mode on the computer.' };
      await saveChatChoice({ chat, choice: { ...choice, mode: change.mode }, reviewed: scope });
    } else {
      if (faster(summary.mode)) return { issue: 'Switch to Ask me before changing projects.' };
      let id: string;
      if (change.action === 'create') {
        const body = projectChange.safeParse(change);
        if (!body.success || body.data.action !== 'create' || !projectSlug(change.name))
          return { issue: 'Enter a project name with letters or numbers.' };
        await checkNewProject(chat);
        await check();
        const saved = await projectWrite(body.data);
        if (!saved) throw Error();
        id = saved;
        created = true;
        await check();
      } else id = change.id;
      await projectWrite({ action: 'link', chat, id });
    }
    chatUpdated(true);
    await check();
    return { workspace: await read(chat) };
  } catch (e) {
    if (created)
      return {
        issue: 'The project was created. Reopen Projects to check the link before trying again.'
      };
    if (isHttpError(e) && a.change.action !== 'mode') return { issue: e.body.message };
    throw e;
  } finally {
    changing.delete(chat);
  }
}
