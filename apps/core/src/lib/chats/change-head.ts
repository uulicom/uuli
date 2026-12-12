// Name the action the approval button will perform. Folder access is a separate decision.
import type { WorkItem } from './work.svelte.ts';

export const changedSomething = (i: WorkItem): boolean =>
  i.state === 'applied' && (!(i.kind === 'command' || i.kind === 'check') || !!i.changed?.length);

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
