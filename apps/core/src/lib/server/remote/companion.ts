import { dayOf, isDay, userDayBounds, userDayStart, type AgentDefinition } from '@uuli/contract';
import { isAway } from '@uuli/funnel';
import { memory } from '@uuli/memory';
import type {
  Action,
  NewChat,
  PhoneOptions,
  PickModel,
  PhoneTask,
  PhoneDay,
  Result
} from '@uuli/remote-protocol';
import { z } from 'zod';
import { PNG } from 'pngjs';
import { AI_NAME } from '../../chats/progress.ts';
import { agentChoice } from '../../chats/team.ts';
import { faster, type ChatChoice } from '../../chats/models.ts';
import { listView } from '../../keepers/views.ts';
import { board } from '../../keepers/list-board.ts';
import { listFolders } from '../chat-folders.ts';
import { catalog, chatChoiceKey, checkedChoice } from '../chat-models.ts';
import { createChat, markChatRetained, waiting } from '../chats.ts';
import { logApproval } from '../approval-history.ts';
import { sessionOf, setPreset } from '../live/session.ts';
import { record } from '../diagnostics.ts';
import { orderList } from '../order/index.ts';
import { factSheet } from '../truth/sheet.ts';
import { listRows, listRow } from '../truth/list.ts';
import { changeTask, taskIndex, taskSpace } from '../tasks.ts';
import { keepTold } from '../you-told.ts';
import { rerunAbilities } from '../abilities/run.ts';
import { answer, remember } from '../watch/keepers.ts';
import { listUpdated, chatUpdated } from '../watch/list-events.ts';
import { dayMoments } from '../watch/moment.ts';
import { setWatch, watchState } from '../watch/sweep.ts';
import { roster } from '../workflows/store.ts';
import { agentIcon, avatarIcon } from '../workflows/identity.ts';
import { chatSettings, workspace, workspaceActions } from './workspace.ts';
import { assertActive } from './ledger.ts';

const id = z
  .string()
  .min(1)
  .max(256)
  .refine((s) => !s.includes('\0'));
const text = (n: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(n)
    .refine((s) => !s.includes('\0'));
const date = z.string().refine(isDay);
const choice = z.strictObject({
  profile: id,
  model: z.string().max(300),
  effort: z.string().max(64)
});
export const setupSchema = z.strictObject({
  folder: z.uuid().optional(),
  agent: id.optional(),
  choice: choice.optional(),
  task: id.optional()
});
export const companionActions = [
  ...workspaceActions,
  z.strictObject({ type: z.literal('chats.create'), setup: setupSchema }),
  z.strictObject({ type: z.literal('agents.portrait'), id, icon: z.string().regex(avatarIcon) }),
  z.strictObject({ type: z.literal('options.read'), chatId: z.uuid().optional() }),
  z.strictObject({ type: z.literal('models.set'), chatId: z.uuid(), choice: choice.nullable() }),
  z.strictObject({ type: z.literal('day.read'), day: date.optional() }),
  z.strictObject({
    type: z.literal('day.pause'),
    minutes: z.union([z.literal(0), z.literal(15), z.literal(30), z.literal(60)])
  }),
  z.strictObject({
    type: z.literal('capture'),
    kind: z.enum(['task', 'note']),
    text: text(280),
    due: date.optional()
  }),
  z.strictObject({ type: z.literal('tasks.board') }),
  z.strictObject({ type: z.literal('tasks.detail'), id }),
  z.strictObject({
    type: z.literal('tasks.change'),
    id,
    change: z.discriminatedUnion('action', [
      z.strictObject({ action: z.enum(['commit', 'dismiss', 'done', 'reopen', 'yours']) }),
      z.strictObject({ action: z.literal('due'), date: date.nullable() }),
      z.strictObject({ action: z.literal('note'), text: text(2000) }),
      z.strictObject({
        action: z.literal('priority'),
        priority: z.union([z.literal(-1), z.literal(0), z.literal(1)])
      })
    ])
  })
] as const;
export async function folders() {
  return (await listFolders()).map((f) => ({
    id: f.id,
    name: f.name,
    ...(f.parent_id ? { parent: f.parent_id } : {})
  }));
}

// Local, user-named programs have no corresponding remote provider contract.
async function phoneCatalog(chat?: string) {
  const c = await catalog(chat);
  return { ...c, profiles: c.profiles.filter((p) => p.cli !== 'acp') };
}
type Catalog = Awaited<ReturnType<typeof phoneCatalog>>;
const targets = (c: Catalog) =>
  c.profiles
    .filter((p) => !p.signInId)
    .sort((a, b) => Number(b.id === c.primary) - Number(a.id === c.primary))
    .map((p) => ({ cli: p.cli, profileId: p.id, mode: 'plan' as const }));
const selection = (c: ChatChoice): PickModel => ({
  profile: c.profile,
  model: c.override?.model ?? '',
  effort: c.override?.effort ?? ''
});
// Leave space below the bridge limit for framing. Only reorder an oversized catalog.
function cappedOptions(o: PhoneOptions, folder?: string, agent?: string): PhoneOptions {
  const bytes = (v: unknown) => Buffer.byteLength(JSON.stringify(v));
  const limit = 104 * 1024;
  if (bytes(o) <= limit) return o;
  const result: PhoneOptions = { ...o, profiles: [], folders: [], agents: [], truncated: true };
  let remaining = limit - bytes(result);
  function add<T>(list: T[], value: T, reserve = 0) {
    const cost = bytes(value) + 1;
    if (cost > remaining - reserve) return false;
    remaining -= cost;
    list.push(value);
    return true;
  }
  const preferred = (id: string) => id === o.primary || id === o.choice?.profile;
  const primary = o.profiles.filter((p) => preferred(p.id));
  for (const p of primary) add(result.profiles, { ...p, models: [] });
  for (const f of o.folders) if (f.id === folder) add(result.folders, f);
  const priority = (a: PhoneOptions['agents'][number]) =>
    a.id === agent ? 0 : a.folder && a.folder === folder ? 1 : !a.folder ? 2 : 3;
  const agents = o.agents.slice().sort((a, b) => priority(a) - priority(b));
  for (const a of agents)
    if (priority(a) < 3) add(result.agents, { ...a, summary: a.summary.slice(0, 80) }, 32 * 1024);
  for (const [i, p] of result.profiles.entries()) {
    const reserve = remaining - Math.floor((remaining - 12 * 1024) / (result.profiles.length - i));
    const source = primary.find((item) => item.id === p.id)!;
    for (const model of source.models) add(p.models, model, reserve);
  }
  for (const f of o.folders) if (f.id !== folder) add(result.folders, f);
  for (const p of o.profiles) if (!preferred(p.id)) add(result.profiles, p);
  const folders = new Set(result.folders.map((f) => f.id));
  for (const a of agents)
    if (priority(a) === 3 && a.folder && folders.has(a.folder))
      add(result.agents, { ...a, summary: a.summary.slice(0, 80) });
  return result;
}
async function options(chat?: string): Promise<PhoneOptions> {
  const c = await phoneCatalog(chat);
  const db = (await memory()).db;
  const team = await roster(db, undefined, targets(c));
  const current = chat
    ? (
        await db.query<{ folder_id: string | null; context: string | null }>(
          'select folder_id,context from chats where id=$1',
          [chat]
        )
      ).rows[0]
    : undefined;
  const folder = current?.folder_id ?? undefined;
  const agent = current?.context?.startsWith('agent:') ? current.context.slice(6) : undefined;
  // Resolve the exact roster again on send. Fetch one extra row to detect truncation.
  const local = await db.query<
    Pick<AgentDefinition, 'id' | 'name' | 'summary' | 'icon' | 'folderId' | 'target'>
  >(
    'select id,name,summary,icon,folder_id as "folderId",target from agents where folder_id is not null and scope<>\'global\' and deleted_at is null order by (id=$1) desc,(folder_id=$2) desc,name,id limit 751',
    [agent ?? null, folder ?? null]
  );
  return cappedOptions(
    {
      ...(local.rows.length > 750 ? { truncated: true } : {}),
      canCreateChat: true,
      ...(chat ? { settings: await chatSettings(chat, c) } : {}),
      folders: await folders(),
      primary: c.primary,
      ...(c.choice ? { choice: selection(c.choice) } : {}),
      profiles: c.profiles.map((p) => ({
        id: p.id,
        provider: AI_NAME[p.cli] ?? p.cli,
        name: p.label,
        model: p.saved.model || p.inherited.model,
        effort: p.saved.effort || p.inherited.effort,
        limited: p.limited,
        needsLogin: !!p.signInId,
        models: p.models.map((m) => ({
          id: m.id,
          label: m.label,
          efforts: m.efforts,
          defaultEffort: m.defaultEffort
        }))
      })),
      agents: [
        ...team,
        ...local.rows
          .slice(0, 750)
          .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
      ].map((a) => ({
        id: a.id,
        name: a.name,
        summary: a.summary.slice(0, 240),
        icon: agentIcon.test(a.icon) || avatarIcon.test(a.icon) ? a.icon : '',
        folder: a.folderId || undefined,
        choice: {
          profile: a.target.profileId ?? '',
          model: a.target.model ?? '',
          effort: a.target.effort ?? ''
        }
      }))
    },
    folder,
    agent
  );
}
// Agent portraits are normalized 256px PNGs. Send a thumbnail only when that
// face is visible on the phone, keeping each reply below the frame budget.
async function portrait(id: string, icon: string) {
  const mem = await memory();
  const active = await mem.db.query(
    "select 1 from agents where id=$1 and icon=$2 and deleted_at is null and (scope='global' or folder_id is not null)",
    [id, icon]
  );
  if (!active.rows.length) throw Error();
  const stored = await mem.getSetting<string>('agent-' + icon);
  if (!stored || stored.length > 400000) throw Error();
  const bytes = Buffer.from(stored, 'base64');
  if (bytes.length < 33 || bytes.readUInt32BE(16) !== 256 || bytes.readUInt32BE(20) !== 256)
    throw Error();
  const source = PNG.sync.read(bytes);
  const small = new PNG({ width: 128, height: 128 });
  for (let y = 0; y < 128; y++)
    for (let x = 0; x < 128; x++) {
      const at = (y * 256 + x) * 8;
      for (let c = 0; c < 4; c++) {
        const i = at + c;
        small.data[(y * 128 + x) * 4 + c] = Math.round(
          (source.data[i] + source.data[i + 4] + source.data[i + 1024] + source.data[i + 1028]) / 4
        );
      }
    }
  return PNG.sync.write(small).toString('base64');
}

async function choose(p: PickModel, c: Catalog) {
  const profile = c.profiles.find((x) => x.id === p.profile && !x.signInId);
  if (!profile || (p.model && !profile.models.some((m) => m.id === p.model))) throw Error();
  const selected = await checkedChoice({
    profile: p.profile,
    ...(p.model || p.effort ? { override: { model: p.model, effort: p.effort } } : {})
  });
  return { profile, selected };
}

export async function startPhoneChat(setup: NewChat, active: () => boolean) {
  const { agent, folder, choice, task } = setup;
  const mem = await memory();
  if (task && !(await listRow(task))) throw Error();
  let picked: ChatChoice | undefined;
  if (agent || choice) {
    const c = await phoneCatalog();
    const specialist = agent
      ? (await roster(mem.db, folder, targets(c))).find((a) => a.id === agent)
      : undefined;
    if (agent && !specialist) throw Error();
    const profile = c.profiles.find(
      (p) => p.id === (choice?.profile ?? specialist?.target.profileId) && !p.signInId
    );
    if (!profile) throw Error();
    const preferred = specialist ? agentChoice(specialist, profile) : undefined;
    picked = choice ? (await choose(choice, c)).selected : await checkedChoice(preferred);
    if (preferred?.mode) picked.mode = preferred.mode;
  }
  // A named agent is the chat context. A task handed to one is included in
  // the visible, editable first message instead of becoming a hidden prompt.
  await assertActive(active);
  const context = agent ? 'agent:' + agent : task ? 'task:' + task : undefined;
  const chat = await createChat({ folder, context }, !picked);
  if (picked) await mem.setSetting(chatChoiceKey(chat.id), picked);
  else if (folder) {
    const inherited = await mem.getSetting<ChatChoice>(chatChoiceKey(chat.id));
    if (faster(inherited?.mode)) await logApproval(chat.id, 'chat-mode', 'allowed', 'chat');
  }
  return chat.id;
}
async function setModel(chat: string, p: PickModel | null, active: () => boolean) {
  const mem = await memory();
  const next = p ? (await choose(p, await phoneCatalog(chat))).selected : null;
  const old = await mem.getSetting<ChatChoice>(chatChoiceKey(chat));
  const same = next && old?.profile === next.profile;
  // Mode changes require their own review. Keep the current mode on a
  // model edit, and retire provider-specific grants when changing accounts.
  if (same && next && old) {
    if (old.mode) next.mode = old.mode;
    if (old.autoProject) next.autoProject = old.autoProject;
  }
  await assertActive(active);
  if (waiting(chat).thinking) throw Error();
  if (!same) {
    const session = sessionOf(chat);
    if (session?.preset) setPreset(chat, session.id, '');
  }
  await markChatRetained(chat);
  await (await import('../chat-model-change.ts')).storeChatChoice(chat, old, next);
  if (!same && old?.mode) await logApproval(chat, 'chat-mode', 'revoked', 'chat');
  record('chat.modelChoice', { scope: 'chat', outcome: next ? 'saved' : 'reset' });
  chatUpdated(true);
}

async function tasks(now: Date, history: boolean) {
  const [{ open, ordered }, closed, flags] = await Promise.all([
    orderList(now),
    history ? listRows({ status: 'done' }, { now }) : [],
    taskIndex()
  ]);
  const rows = board(listView(ordered, open), closed, now);
  const items: PhoneTask[] = [];
  for (const { k, home, group } of [
    ...rows.requests,
    ...rows.mine,
    ...rows.waiting,
    ...rows.dates.filter((d) => d.home === 'dates'),
    ...rows.history.slice(0, 60)
  ]) {
    if (k.kind === 'scam') continue;
    const due = k.due_day ?? (k.due ? dayOf(new Date(k.due)) : undefined);
    items.push({
      id: k.id,
      title: k.title.slice(0, 240),
      priority: flags[k.id]?.priority ?? 0,
      due,
      who: k.who?.slice(0, 100),
      unsure: k.unsure,
      dismissed: k.status === 'dismissed',
      group:
        home === 'history'
          ? 'completed'
          : home === 'requests'
            ? 'requests'
            : home === 'waiting'
              ? 'waiting'
              : due && due > dayOf(now)
                ? 'upcoming'
                : group === 'Later'
                  ? 'upcoming'
                  : 'today'
    });
  }
  return items;
}
async function daySummary(day?: string): Promise<PhoneDay> {
  const now = new Date();
  const current = dayOf(userDayStart(now));
  const d = day && isDay(day) ? day : current;
  const { from, to } = userDayBounds(d);
  const db = (await memory()).db;
  const [sheet, noted, board, watch] = await Promise.all([
    factSheet(now, { from, to }, { day: d }),
    dayMoments(db, from, to),
    tasks(now, false),
    watchState()
  ]);
  const events = sheet.events
    .filter((e) => e.on && e.going !== false && e.title)
    .map((e) => ({
      at: e.at,
      title: e.title!.slice(0, 180),
      event: true,
      source: 'Calendar',
      minutes:
        e.end && !e.allDay ? Math.round((Date.parse(e.end) - Date.parse(e.at)) / 60000) : undefined
    }));
  // Keep only short labels. Never send raw messages, window contents, paths or attendees.
  const recent = noted
    .filter((m) => m.kind !== 'event' && m.kind === 'focus' && m.app && !isAway(m.app))
    .slice(-24)
    .map((m) => ({
      at: m.at,
      title: m.app!.slice(0, 100),
      source: 'Activity',
      event: false,
      minutes: m.minutes ?? undefined
    }));
  return {
    day: d,
    today: dayOf(now),
    now: now.toISOString(),
    zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    moments: [...events.slice(0, 60), ...recent].sort(
      (a, b) => Date.parse(a.at) - Date.parse(b.at)
    ),
    attention: board
      .filter((t) => t.group === 'requests' || t.group === 'today')
      .sort((a, b) => b.priority - a.priority)
      .slice(0, 6),
    watching: watch.on,
    paused: !!watch.pausedUntil && new Date(watch.pausedUntil) > now
  };
}
export async function companion(
  a: Action,
  active: () => boolean,
  visible: (ids: string[]) => Promise<Set<string>>
): Promise<Result> {
  const mem = await memory();
  switch (a.type) {
    case 'agents.portrait':
      return { portrait: await portrait(a.id, a.icon) };
    case 'chats.create': {
      const chatId = await startPhoneChat(a.setup, active);
      chatUpdated(true);
      return { chatId };
    }
    case 'workspace.read':
    case 'workspace.change':
      return workspace(a, active, visible);
    case 'options.read':
      return { options: await options(a.chatId) };
    case 'models.set':
      if (!(await visible([a.chatId])).has(a.chatId)) throw Error();
      await setModel(a.chatId, a.choice, active);
      return {};
    case 'day.read':
      return { day: await daySummary(a.day) };
    case 'day.pause': {
      const watch = await watchState();
      if (
        !watch.on ||
        (!a.minutes && (!watch.pausedUntil || new Date(watch.pausedUntil) <= new Date()))
      )
        throw Error();
      await assertActive(active);
      await setWatch(a.minutes ? 'pause' : 'resume', a.minutes || undefined);
      return {};
    }
    case 'tasks.board':
      return { board: (await tasks(new Date(), true)).slice(0, 200) };
    case 'tasks.detail': {
      const detail = await taskSpace(a.id);
      if (!detail) throw Error();
      const allowed = await visible(detail.chats.map((x) => x.id));
      return {
        notes: detail.notes.slice(0, 12).map((n) => n.note!.slice(0, 2000)),
        related: detail.chats
          .filter((c) => allowed.has(c.id))
          .slice(0, 10)
          .map((c) => ({ chatId: c.id, title: c.title }))
      };
    }
    case 'tasks.change': {
      const k = await listRow(a.id);
      const change = a.change;
      if (
        !k ||
        k.kind === 'scam' ||
        ['done', 'dismissed', 'past'].includes(k.status) !== (change.action === 'reopen')
      )
        throw Error();
      await assertActive(active);
      if (change.action === 'priority' || change.action === 'note') {
        if (
          !(await changeTask(
            change.action === 'note'
              ? { id: a.id, ...change }
              : { id: a.id, priority: change.priority }
          ))
        )
          throw Error();
      } else {
        if (
          !(await answer(
            mem.db,
            a.id,
            change.action,
            change.action === 'due' ? change.date : undefined
          ))
        )
          throw Error();
      }
      listUpdated();
      void rerunAbilities().catch(() => {});
      return {};
    }
    case 'capture': {
      await assertActive(active);
      if (a.kind === 'note') {
        if (a.due) throw Error();
        const result = await keepTold(a.text, 'remember', { text: a.text, app: 'Uuli Mobile' });
        return { saved: 'held' in result ? 'held' : result.fresh ? 'created' : 'existing' };
      }
      const result = await remember(mem.db, a.text, {
        typed: true,
        app: 'Uuli Mobile',
        due: a.due && isDay(a.due) ? { day: a.due } : undefined
      });
      if (result.ok) listUpdated();
      return { saved: !result.ok ? 'held' : result.already ? 'existing' : 'created' };
    }
    default:
      throw Error();
  }
}
