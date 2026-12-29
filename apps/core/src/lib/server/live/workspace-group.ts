// A project link is a reference to an already registered project, never a
// write grant. Resolve each selected repository again at the point of use.
import { createHmac, randomBytes } from 'node:crypto';
import { basename, dirname } from 'node:path';
import { record } from '../diagnostics.ts';
import { z } from 'zod';
import { memory } from '@uuli/memory';
import type { AccessChoice } from '@uuli/contract';
import { checkpointGit } from '@uuli/platform';
import { projectKey, treeKey, previousTreesKey } from '../folder-defaults.ts';
import { readRepoConfig, reviewRepository } from '../repo-config.ts';
import { selectionKey, switching } from '../hosts/selection.ts';
import { projectActions } from '../../chats/repo-config.ts';
import type { Project } from '../../chats/projects.ts';
import type { Workspace, WorkspaceResult } from '../../chats/workspace.ts';
import { addable } from './write-scope.ts';
import { inside, titlesOnlyAt } from './scope.ts';
import { checkoutIdentity } from './checkout-identity.ts';
import { ordinary } from './checkpoint-space.ts';
import { commandsRunning } from './guard.ts';
import {
  sessionOf,
  canRecoverTerminal,
  clearOffers,
  purposeOf,
  sharedCheckout,
  reserveCheckout
} from './session.ts';
import {
  beginWork,
  branchChoices,
  chatCheckouts,
  checkoutRegistration,
  cleanPreview,
  commonDir,
  currentBranch,
  featureBranch,
  linked,
  linkedCheckout,
  previewHead,
  readCheckout,
  startingWork,
  type Worktree
} from './worktree.ts';

const key = randomBytes(32);
const sign = (data: unknown) =>
  createHmac('sha256', key).update(JSON.stringify(data)).digest('hex');
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const selected = z
  .array(digest)
  .max(8)
  .refine((v) => new Set(v).size === v.length);
const request = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('actions') }),
  z.strictObject({ op: z.literal('register'), token: digest }),
  z.strictObject({ op: z.literal('view') }),
  z.strictObject({ op: z.literal('link'), ids: selected, token: digest }),
  z.strictObject({
    op: z.literal('start'),
    branch: z.string().regex(featureBranch),
    base: z.string().max(1200),
    ids: selected,
    token: digest,
    files: z.array(z.string().max(1024)).max(120)
  }),
  z.strictObject({ op: z.literal('stack') }),
  z.strictObject({ op: z.literal('rebase'), token: digest })
]);
type Member = {
  id: string;
  name: string;
  path: string;
  shown: string;
  common: string;
  identity: string;
};
type Bound = { id: string; identity: string };
const binding = (m: Member) => ({ id: m.id, identity: m.identity });
const links = (id: string) => 'workspace-companions:' + id;
const fail = (message: string) => ({ ok: false as const, message });
const stale = 'The project changed. Reopen work sessions to review it again.';
const blocked = 'Check the project, file access and local branches, then try again.';
const inflight = new Set<string>();
function repository(path: string, access: AccessChoice) {
  const root = addable(path, access);
  if (!root.ok || root.kind !== 'code' || titlesOnlyAt(root.path, access)) return;
  const common = commonDir(root.path);
  if (!common || !addable(dirname(common), access).ok || titlesOnlyAt(dirname(common), access))
    return;
  const ids = [root.path, common].map((dir) => checkoutIdentity(dir));
  if (ids.some((id) => !id)) return;
  return {
    path: root.path,
    shown: root.shown,
    common,
    identity: ids.join('|')
  };
}
function member(project: Project, access: AccessChoice): Member | undefined {
  const root = repository(project.path, access);
  if (root?.shown === project.path) return { ...root, id: project.id, name: project.name };
}
function disjoint(members: Member[]) {
  return members.every((m, i) =>
    members.every(
      (other, j) =>
        i === j ||
        (m.common !== other.common && !inside(m.path, other.path) && !inside(other.path, m.path))
    )
  );
}
async function primary(chat: string) {
  const mem = await memory();
  const access = await mem.getSetting<AccessChoice>('access');
  if (!access?.liveReads || !access.liveWrites || !access.aiReadsText || access.privateMode) return;
  const path = await mem.getSetting<string>(projectKey(chat));
  if (!path) return;
  const rows = await mem.db.query<Pick<Project, 'id' | 'name' | 'path' | 'code'>>(
    "select value->>'id' as id,value->>'name' as name,value->>'path' as path, value->>'code'='true' as code from settings where key like 'project-library:%' order by value->>'name'"
  );
  const projects = rows.rows.map((p) => ({ ...p, pinned: false }));
  const project = projects.find((p) => p.path === path);
  const root = project && member(project, access);
  if (!root) return;
  const saved = await mem.getSetting<{ root: Bound; members: Bound[] }>(links(root.id));
  const bound = saved?.root.identity === root.identity ? saved.members : [];
  return { root, access, projects, bound };
}
type Source = NonNullable<Awaited<ReturnType<typeof primary>>>;
function resolve(source: Source, id: string, linkedOnly = true) {
  const project = source.projects.find((p) => p.id === id);
  const m = project && member(project, source.access);
  if (
    !m ||
    !disjoint([source.root, m]) ||
    (linkedOnly && !source.bound.some((row) => row.id === id && row.identity === m.identity))
  )
    return;
  return m;
}

export async function groupFor(chat: string, tree: Worktree) {
  if (!tree.companions?.length) return [];
  const source = await primary(chat);
  if (
    !source ||
    tree.source !== source.root.path ||
    tree.common !== source.root.common ||
    !linked(tree)
  )
    return [];
  const choices = source.bound.map((m) => resolve(source, m.id)).filter((m) => !!m);
  return tree.companions.flatMap((c) => {
    const m = choices.find((r) => r.path === c.source && r.common === c.common);
    return m &&
      linked(c) &&
      c.identity &&
      c.branch === tree.branch &&
      addable(c.folder, source.access).ok &&
      !titlesOnlyAt(c.folder, source.access)
      ? [{ id: m.id, name: m.name, tree: c }]
      : [];
  });
}

// An active worktree can identify its original project for review. It cannot
// substitute for a chat link when changing branches, stacks or permissions.
async function actionView(chat: string, token?: string): Promise<WorkspaceResult> {
  const mem = await memory();
  const access = await mem.getSetting<AccessChoice>('access');
  if (!access?.liveReads || !access.liveWrites || !access.aiReadsText || access.privateMode)
    return fail(
      'Check file access, full text and Private mode in Settings before using project actions.'
    );
  if (switching.has(chat) || (await mem.getSetting(selectionKey(chat))))
    return fail('Project actions run locally. Review Project hosts before switching computers.');
  const path = await mem.getSetting<string>(projectKey(chat));
  const session = sessionOf(chat);
  const tree = session ? session.worktree : await mem.getSetting<Worktree>(treeKey(chat));
  const invalid =
    'Uuli couldn’t verify this working copy. Check its original Git folder and worktree registration, then try again.';
  if (!session && (!canRecoverTerminal(chat) || startingWork(chat))) return fail(invalid);
  const target = tree?.source ?? session?.folder ?? path;
  if (!target)
    return { ...fail('Choose a local Git project to review its actions.'), chooseProject: true };
  const root = repository(target, access);
  if (!root || ((tree || session) && root.path !== target))
    return fail('Check that the original Git folder is available and allows full file access.');
  const checkout = tree && linkedCheckout(tree);
  const copy = tree && addable(tree.folder, access);
  if (
    tree &&
    (!tree.identity ||
      !checkout ||
      !copy?.ok ||
      copy.path !== tree.folder ||
      tree.common !== root.common ||
      titlesOnlyAt(copy.path, access))
  )
    return fail(invalid);
  const { projectAt, changeProject, projectChange } = await import('../projects.ts');
  const project = await projectAt(root.shown);
  if (token && project) return fail('The project link changed. Check the project again.');
  // Older team chats saved the verified source as an absolute path.
  if (path && path !== root.shown && path !== root.path) {
    const selected = await projectAt(path);
    return {
      ...fail(
        'This chat and its working copy point to different projects. Choose a project to review separately. Your session stays as it is.'
      ),
      targets: [project, selected].flatMap((p) =>
        p && member(p, access) ? [{ path: p.path, id: p.id }] : []
      )
    };
  }
  const view: Workspace = {
    name: project?.name ?? basename(root.path),
    path: root.shown,
    pending: false,
    actions: [],
    sessionOnly: !path,
    copy: copy?.ok && checkout ? { path: copy.shown, branch: checkout.branch } : undefined
  };
  if (!project) {
    const registration = sign(['register', chat, session?.id, path, root, tree?.identity]);
    if (!token) return { ok: true, view: { ...view, registration } };
    if (token !== registration) return fail(stale);
    // This only adds the verified original to Projects. Never relink the chat
    // or change its mode, worktree or grants while a session is open.
    try {
      await changeProject(projectChange.parse({ action: 'import', paths: [root.shown] }));
      record('project.change', { action: 'import', ok: true });
    } catch {
      record('project.change', { action: 'import', ok: false });
      return fail(
        'Couldn’t add the original folder to Projects. Check folder access and try again.'
      );
    }
    return actionView(chat);
  }
  const config = await reviewRepository(root.shown, 'inspect');
  view.config = config.source;
  view.pending = config.state === 'pending' || config.state === 'blocked';
  if (tree && view.copy) {
    if (!linkedCheckout(tree)) return fail(invalid);
    const current = readRepoConfig(tree.folder);
    view.copy.source = current?.source;
    if (current && 'problem' in current)
      view.copy.problem =
        current.problem === config.problem
          ? 'Both files have the issue below. Fix it in both folders, then check again.'
          : current.problem;
    else if (current?.revision !== config.revision || config.problem)
      view.copy.problem =
        'The settings in the working copy and original folder must match before actions can run. Review both files and update them manually.';
  }
  if (
    config.state === 'applied' &&
    !config.problem &&
    config.config &&
    config.revision &&
    !view.copy?.problem
  )
    view.actions = projectActions(config.config, config.revision);
  return { ok: true, view };
}
function workspace({ root }: Source): Workspace {
  return { name: root.name, path: root.shown, pending: false, actions: [] };
}
const local = (path: string) =>
  branchChoices(path).then((rows) => rows.filter((r) => r.ref.startsWith('refs/heads/')));
async function describe(chat: string, source: Source) {
  const { root, access, projects, bound } = source;
  const other = projects.filter((p) => p.id !== root.id && p.code);
  // Only inspect linked repositories. Display the remaining project labels
  // from the library until the user actually chooses a repository.
  const companions = await Promise.all(
    other.map(async (p) => {
      const m = bound.some((b) => b.id === p.id) && resolve(source, p.id);
      const branch = m && currentBranch(m.path, m.common);
      const tip =
        m && branch
          ? (await local(m.path)).find((b) => b.ref === 'refs/heads/' + branch)
          : undefined;
      return {
        id: p.id,
        name: p.name,
        path: p.path,
        linked: !!m,
        ref: tip ? tip.ref + '@' + tip.sha : undefined
      };
    })
  );
  const [bases, snapshot] = await Promise.all([
    local(root.path),
    readCheckout(chat, root.path, access)
  ]);
  const files =
    snapshot?.review.files.map((f) => f.name).filter((f) => snapshot.movable.has(f)) ?? [];
  const checkout = snapshot
    ? {
        token: snapshot.review.token,
        branch: snapshot.review.branch,
        sha: snapshot.review.sha,
        files,
        skipped: snapshot.review.skipped + snapshot.review.files.length - files.length
      }
    : undefined;
  const token = sign([chat, root, bound, companions, bases, checkout]);
  return { ...workspace(source), companions, bases, source: checkout, token };
}

export function orderStack<T extends { branch: string; parentBranch?: string }>(rows: T[]): T[] {
  const byName = new Map(rows.map((r) => [r.branch, r]));
  if (byName.size !== rows.length) throw Error();
  const order: T[] = [];
  const pending = new Set<T>();
  function visit(row: T) {
    if (pending.has(row)) throw Error();
    if (order.includes(row)) return;
    pending.add(row);
    const parent = row.parentBranch && byName.get(row.parentBranch);
    if (parent) visit(parent);
    pending.delete(row);
    order.push(row);
  }
  for (const row of rows) visit(row);
  return order;
}
async function planStack(chat: string, source: Source) {
  const { root, bound } = source;
  const members = [root, ...bound.map((b) => resolve(source, b.id)).filter((m) => !!m)];
  const mem = await memory();
  const owners = await mem.db.query<{ id: string }>(
    "select c.id from chats c join settings s on s.key='chat-project:'||c.id where c.archived_at is null and s.value=to_jsonb($1::text)",
    [root.shown]
  );
  const trees = await chatCheckouts(owners.rows.map((r) => r.id));
  const plan = [];
  for (const m of members) {
    const managed = trees.flatMap((c) => {
      const t = c.worktree;
      return t?.identity &&
        t.parentBranch &&
        t.initial &&
        t.common === m.common &&
        t.source === m.path &&
        linked(t) &&
        addable(t.folder, source.access).ok &&
        !titlesOnlyAt(t.folder, source.access)
        ? [{ ...t, baseOid: t.initial, parent: t.parentBranch, owner: c.chat, active: !!c.id }]
        : [];
    });
    if (!managed.length) continue;
    const bases = await local(m.path);
    const changed = new Set<string>();
    for (const t of orderStack([...new Map(managed.map((t) => [t.folder, t])).values()])) {
      const head = await previewHead(t);
      const onto = bases.find((b) => b.ref === 'refs/heads/' + t.parent)?.sha;
      if (!head || !onto) continue;
      const affected = onto !== t.baseOid || changed.has(t.parent);
      if (affected) changed.add(t.branch);
      plan.push({
        tree: t,
        member: m,
        step: {
          project: m.name,
          branch: t.branch,
          parent: t.parent,
          head,
          onto,
          affected,
          active: t.active
        }
      });
    }
  }
  return { plan, token: sign([chat, root, bound, plan]) };
}

async function stack(
  chat: string,
  source: Source,
  token: string | undefined,
  busy: (id: string) => boolean
): Promise<WorkspaceResult> {
  const { plan, token: revision } = await planStack(chat, source);
  if (!token)
    return {
      ok: true,
      view: { ...workspace(source), stack: plan.map((row) => row.step), token: revision }
    };
  if (token !== revision) return fail(stale);
  const affected = plan.filter((r) => r.step.affected);
  if (!affected.length) return fail('This stack is already up to date.');
  const tips = new Map<string, string>();
  const changes = [];
  for (const { tree, step, member } of affected) {
    const reg = checkoutRegistration(tree.folder, tree.common);
    const inactive = () =>
      !sessionOf(tree.owner) &&
      !startingWork(tree.owner) &&
      !busy(tree.owner) &&
      !commandsRunning(tree.folder) &&
      linked(tree);
    if (
      !reg ||
      !inactive() ||
      sharedCheckout({ ...tree, id: null, chat: tree.owner }) ||
      !(await cleanPreview(tree))
    )
      return fail('Commit your changes and close affected work sessions before rebasing.');
    const repo = await checkpointGit(tree.folder, tree.common, reg);
    const onto = tips.get(member.id + '/' + tree.parent) ?? step.onto;
    const ready = await repo.replay(tree.branch, step.head, tree.baseOid, onto, (path) =>
      ordinary(tree.folder, path, source.access)
    );
    if (!ready.ok)
      return {
        ok: false,
        message: 'Rebase paused. Review overlapping files in Changes.',
        conflict: { chat, branch: tree.branch, parent: tree.parent, files: ready.conflict }
      };
    changes.push({ tree, member, ready, step, onto, inactive, repo });
    tips.set(member.id + '/' + tree.branch, ready.tip);
  }
  const mem = await memory();
  for (const { tree, member, ready, step, onto, inactive, repo } of changes) {
    const now = await primary(chat);
    if (
      !now ||
      now.root.identity !== source.root.identity ||
      JSON.stringify(now.access) !== JSON.stringify(source.access) ||
      (member.id !== now.root.id && resolve(now, member.id)?.identity !== member.identity) ||
      (await mem.getSetting(projectKey(tree.owner))) !== source.root.shown ||
      !inactive() ||
      !(await cleanPreview(tree)) ||
      (await previewHead(tree)) !== step.head ||
      (await repo.revision('refs/heads/' + tree.parent)) !== onto
    )
      return fail(stale);
    const release = reserveCheckout({ folder: tree.folder, chat: tree.owner, id: null });
    if (!release) return fail(stale);
    try {
      await ready.apply(inactive);
      const update = (t: Worktree) => {
        if (t.folder === tree.folder && t.branch === tree.branch && t.initial === tree.baseOid)
          t.initial = onto;
        t.companions?.forEach(update);
      };
      const current = await mem.getSetting<Worktree>(treeKey(tree.owner));
      if (current) {
        update(current);
        await mem.setSetting(treeKey(tree.owner), current);
      }
      const previous = await mem.getSetting<Worktree[]>(previousTreesKey(tree.owner));
      if (previous) {
        previous.forEach(update);
        await mem.setSetting(previousTreesKey(tree.owner), previous);
      }
    } finally {
      release();
    }
  }
  return { ok: true };
}
export async function workspaceRequest(
  chat: string,
  body: unknown,
  busy: (id: string) => boolean,
  signal?: AbortSignal
): Promise<WorkspaceResult> {
  const parsed = request.safeParse(body);
  if (!parsed.success) return fail('Choose a valid project action.');
  const input = parsed.data;
  const action =
    input.op === 'start'
      ? input.files.length
        ? 'move'
        : 'branch'
      : input.op === 'link' || input.op === 'rebase'
        ? input.op
        : null;
  let result: WorkspaceResult = fail(blocked);
  try {
    result = await execute(chat, input, busy, signal);
  } catch {
    result = fail(blocked);
  }
  if (action) record('chat.checkpoint', { action, outcome: result.ok ? 'done' : 'failed' });
  return result;
}
async function execute(
  chat: string,
  input: z.infer<typeof request>,
  busy: (id: string) => boolean,
  signal?: AbortSignal
): Promise<WorkspaceResult> {
  if (input.op === 'actions' || input.op === 'register')
    return actionView(chat, input.op === 'register' ? input.token : undefined);
  const source = await primary(chat);
  if (!source) return fail(blocked);
  const { root } = source;
  if (inflight.has(root.id)) return fail('Wait for the current project change to finish.');
  inflight.add(root.id);
  try {
    if (input.op === 'view') return { ok: true, view: await describe(chat, source) };
    if (busy(chat) || startingWork(chat) || commandsRunning(root.path))
      return fail('Finish active work before changing this project.');
    if (input.op === 'stack' || input.op === 'rebase')
      return await stack(chat, source, input.op === 'rebase' ? input.token : undefined, busy);
    const view = await describe(chat, source);
    if (view.token !== input.token) return fail(stale);
    const members: Member[] = [];
    for (const id of input.ids) {
      const m = resolve(source, id, input.op === 'start');
      if (!m) return fail('Choose available Git projects in separate folders.');
      members.push(m);
    }
    if (!disjoint([root, ...members])) return fail('Choose separate Git repositories.');
    if (input.op === 'link') {
      await (
        await memory()
      ).setSetting(links(root.id), { root: binding(root), members: members.map(binding) });
      return { ok: true };
    }
    if (!canRecoverTerminal(chat) || purposeOf(chat, root.shown))
      return fail('Finish the current session or work request first.');
    const moving = input.files.length > 0;
    if (
      moving &&
      (!view.source ||
        input.base !== 'refs/heads/' + view.source.branch + '@' + view.source.sha ||
        input.files.some((f) => !view.source?.files.includes(f)) ||
        sharedCheckout({ folder: root.path, chat, id: null }))
    )
      return fail(stale);
    if (
      !view.bases.some((b) => b.ref + '@' + b.sha === input.base) ||
      view.bases.some((b) => b.ref === 'refs/heads/' + input.branch)
    )
      return fail('Choose a local base and a new feature branch.');
    const companions = [];
    for (const m of members) {
      const selection = view.companions.find((c) => c.id === m.id)?.ref;
      const refs = await local(m.path);
      if (!selection || refs.some((b) => b.ref === 'refs/heads/' + input.branch))
        return fail('Choose a new branch name that is available in every selected project.');
      companions.push({ path: m.path, selection });
    }
    const current = async () => {
      const now = await primary(chat);
      return (
        !!now &&
        now.root.identity === root.identity &&
        now.root.id === root.id &&
        JSON.stringify(now.access) === JSON.stringify(source.access) &&
        !busy(chat) &&
        !commandsRunning(root.path) &&
        (!moving || !sharedCheckout({ folder: root.path, chat, id: null })) &&
        members.every(
          (m) => resolve(now, m.id)?.identity === m.identity && !commandsRunning(m.path)
        )
      );
    };
    const done = await beginWork(
      chat,
      root.shown,
      moving ? 'head' : 'branch',
      input.base,
      false,
      signal,
      [],
      moving ? { token: view.source!.token, files: input.files } : undefined,
      { branch: input.branch, move: moving, companions, current }
    );
    if (!done.ok) return done;
    clearOffers(chat);
    return { ok: true };
  } catch {
    return fail(
      'Uuli stopped before it could finish. Check worktree status and reopen work sessions.'
    );
  } finally {
    inflight.delete(root.id);
  }
}
