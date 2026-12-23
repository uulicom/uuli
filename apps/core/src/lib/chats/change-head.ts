// Name the action the approval button will perform. Folder access is a separate decision.
import type { WorkItem, WorkSet } from './work.svelte.ts';

export const changedSomething = (i: WorkItem): boolean =>
  !i.previewOnly &&
  i.state === 'applied' &&
  (!(i.kind === 'command' || i.kind === 'check') || !!i.changed?.length);

const readyToApprove = (i: WorkItem) => i.state === 'waiting' && !i.folder;

const actions = {
  create: ['Save this file?', 'Save file', 'Save', 'New file'],
  edit: ['Save changes to this file?', 'Save changes', 'Edit', 'Edit'],
  write: ['Replace this file?', 'Replace file', 'Replace', 'Replace'],
  move: ['Move this file?', 'Move file', 'Move', 'Move'],
  delete: ['Move this file to the Trash?', 'Move to Trash', 'Move', 'Move to Trash'],
  command: ['Run this command?', 'Run command', 'Run', 'Command'],
  check: ['Run this check?', 'Run check', 'Run', 'Check'],
  commit: ['Commit these changes?', 'Commit changes', 'Commit', 'Commit']
} satisfies Record<WorkItem['kind'], [question: string, button: string, verb: string, row: string]>;

export const proposedAction = (i: WorkItem) => actions[i.kind][3];

function approval(waiting: readonly WorkItem[]) {
  const count = waiting.length;
  const kind = waiting[0].kind;
  const [question, button, verb] = actions[kind];
  if (count === 1) {
    if (kind === 'create' && waiting[0].doc?.name === 'PDF')
      return { question: 'Save this PDF?', button: 'Save PDF' };
    return { question, button };
  }
  if (!waiting.every((i) => i.kind === kind) || ['check', 'command', 'commit'].includes(kind))
    return { question: `Review ${count} changes`, button: `Apply ${count} changes` };
  const files = `${count} files`;
  const label =
    kind === 'delete'
      ? `Move ${files} to Trash`
      : kind === 'edit'
        ? `Save changes to ${files}`
        : `${verb} ${files}`;
  return { question: label + '?', button: label };
}

export function changeCard(items: readonly WorkItem[], asks: number) {
  const done = items.filter(changedSomething).length;
  const waiting = items.filter(readyToApprove);
  const next = waiting.length ? approval(waiting) : null;
  const access = asks ? `${asks} ${asks === 1 ? 'folder needs' : 'folders need'} permission` : '';
  if (!done && !access && next) return { head: next.question, button: next.button };
  const head =
    [
      done && (next || asks) ? `${done} completed` : '',
      next ? `${waiting.length} pending` : '',
      access
    ]
      .filter(Boolean)
      .join(', ') || 'What Uuli changed';
  return { head, button: next?.button };
}

/** Saving skips changes waiting for folder access. Discard affects every pending change. */
export function changeGroups(set: Pick<WorkSet, 'items' | 'asks'>) {
  const pending = set.items.filter((i) => i.state === 'waiting');
  const done = set.items.filter(changedSomething);
  const groups = [
    { label: 'Ready for review', items: pending.filter(readyToApprove) },
    ...(set.asks ?? []).map((folder) => ({
      label: 'Needs folder access',
      folder,
      items: pending.filter((i) => i.folder === folder.path)
    })),
    { label: 'Completed', items: done },
    {
      label: 'Other activity',
      items: set.items.filter((i) => i.state !== 'waiting' && !changedSomething(i))
    }
  ].filter((g) => g.items.length);
  return { groups, pending: pending.length, completed: done.length };
}

export function discardLabel(count: number) {
  return `Discard ${count} pending ${count === 1 ? 'change' : 'changes'}`;
}

export function previewLabel(item: WorkItem, expanded: boolean) {
  if (item.source !== undefined) {
    const details =
      item.media?.type === 'audio' ||
      item.media?.type === 'video' ||
      /^v\d+, .+, \d+ bytes$/.test(item.source);
    if (details) return null;
    return expanded ? 'Hide source text' : 'Show source text';
  }
  if (!item.diff.length) return null;
  if (item.kind === 'create') {
    if (item.state === 'waiting') return expanded ? 'Hide preview' : 'Preview file';
    return expanded ? 'Hide lines' : 'Show lines';
  }
  return expanded ? 'Hide changes' : 'Show changes';
}

export function savedFileLabel(item: WorkItem) {
  if (item.previewOnly) return 'Video preview';
  if (item.state !== 'applied' || !['create', 'edit', 'write'].includes(item.kind)) return null;
  if (item.kind !== 'create' || item.doc || item.binary) return 'File saved';
  return 'File saved · ' + item.added + (item.added === 1 ? ' line' : ' lines');
}

/** Only a complete new file in the same answer can stand in for a draft. */
export function draftMatches(text: string, item: WorkItem) {
  const normalize = (s: string) => s.replace(/\r\n/g, '\n').replace(/\n$/, '');
  return (
    item.kind === 'create' &&
    !item.binary &&
    (item.state === 'waiting' || item.state === 'applied') &&
    item.diff.length > 0 &&
    item.diff.every((line) => line.op === '+') &&
    normalize(text) === normalize(item.diff.map((line) => line.text).join('\n'))
  );
}

export function draftInFile(text: string, sets: WorkSet[]) {
  return sets.some((set) => set.items.some((item) => draftMatches(text, item)));
}

export const commandOnly = (item: WorkItem) =>
  (item.kind === 'command' || item.kind === 'check') &&
  !item.changed?.length &&
  (item.state === 'applied' || item.state === 'failed');

export function commandResult(item: WorkItem) {
  if (item.timedOut) return 'Timed out';
  if (item.state === 'failed') return 'Failed';
  if (item.code == null) return 'Stopped';
  if (item.code === 0) return item.kind === 'check' ? 'Passed' : 'Exit 0';
  return 'Exit ' + item.code;
}

export function commandHeading(items: WorkItem[]) {
  const checks = items.filter((i) => i.kind === 'check').length;
  const commands = items.length - checks;
  const timed = items.filter((i) => i.timedOut).length;
  const stopped = items.filter((i) => !i.timedOut && i.code == null && i.state !== 'failed').length;
  const failed = items.filter(
    (i) => !i.timedOut && (i.state === 'failed' || (i.code != null && i.code !== 0))
  );
  const failures = failed.filter((i) => i.kind === 'check' || i.state === 'failed').length;
  const exits = failed.length - failures;
  return {
    title: [
      commands && (commands === 1 ? '1 command' : commands + ' commands'),
      checks && (checks === 1 ? '1 check' : checks + ' checks')
    ]
      .filter(Boolean)
      .join(' · '),
    status:
      [
        failures && failures + ' failed',
        exits && (exits === 1 ? '1 nonzero exit' : exits + ' nonzero exits'),
        timed && timed + ' timed out',
        stopped && stopped + ' stopped'
      ]
        .filter(Boolean)
        .join(' · ') || (checks ? 'Passed' : '')
  };
}

/** Keep commands without file effects out of the change and approval cards. */
export function changeSummary(sets: WorkSet[]) {
  const activity: WorkItem[] = [];
  const visible: WorkSet[] = [];
  const folded: WorkSet[] = [];
  const files = new Map<string, string>();
  let changes = 0,
    checks = 0,
    commands = 0,
    commits = 0;
  for (const set of sets) {
    const done: WorkItem[] = [];
    const other: WorkItem[] = [];
    for (const i of set.items) {
      if (commandOnly(i)) {
        activity.push(i);
        continue;
      }
      if (
        (i.media && (set.mode === 'ask' || i.doc)) ||
        i.state !== 'applied' ||
        i.timedOut ||
        i.note ||
        ((i.kind === 'command' || i.kind === 'check') && i.code !== 0)
      ) {
        other.push(i);
        continue;
      }
      done.push(i);
      if (i.kind === 'command' || i.kind === 'check')
        for (const path of i.changed ?? []) files.set((i.path ?? i.shown) + '/' + path, path);
      if (i.kind === 'check') checks++;
      else if (i.kind === 'command') commands++;
      else if (i.kind === 'commit') commits++;
      else {
        changes += i.revisions ?? 1;
        files.set(i.path ?? i.shown, i.shown);
      }
    }
    if (other.length || set.asks?.length) visible.push({ ...set, items: other });
    if (done.length) folded.push({ ...set, items: done, asks: [], code: undefined });
  }
  // Keep a single delivered file immediately accessible outside coding sessions.
  if (
    changes === 1 &&
    !commands &&
    !checks &&
    !commits &&
    !visible.length &&
    folded[0]?.mode === 'ask'
  )
    return { activity, visible: folded, folded: [], label: '', file: '' };
  const parts: string[] = [];
  if (changes) parts.push(changes === 1 ? '1 change' : changes + ' changes');
  if (files.size > 1) parts.push(files.size + (changes ? ' files' : ' files changed'));
  if (!changes && files.size === 1) parts.push('1 file changed');
  if (checks) parts.push(checks === 1 ? '1 check passed' : checks + ' checks passed');
  if (commands) parts.push(commands === 1 ? '1 command' : commands + ' commands');
  if (commits) parts.push(commits === 1 ? '1 commit' : commits + ' commits');
  const file = files.size === 1 ? [...files.values()][0] : '';
  return { activity, visible, folded, label: parts.join(' · '), file };
}

// A reply may describe a proposal that was approved while it was streaming.
export function saveReceipt(sets: WorkSet[] | undefined, computer: string) {
  const items =
    sets
      ?.flatMap((set) => set.items)
      .filter((item) => !item.previewOnly && ['create', 'write', 'edit'].includes(item.kind)) ?? [];
  if (!items.length || !items.every((i) => i.state === 'applied')) return '';
  return items.length === 1
    ? `File saved on this ${computer}`
    : `${items.length} files saved on this ${computer}`;
}
