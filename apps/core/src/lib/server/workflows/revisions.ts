import { origin } from '../live/github.ts';
import { z } from 'zod';
import { repositoryIdentity as identity, requireDiscovery } from './revision-evidence.ts';
import { validRef } from '../live/repo.ts';
import {
  commonDir,
  inspectProjectGit,
  linked,
  previewHead,
  type Worktree
} from '../live/worktree.ts';
import { hasToken } from '../gate/stand-ins.ts';
import { WorkflowError } from './errors.ts';
import type { Task, Step } from './store-types.ts';

const sha = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/);
const branch = z
  .string()
  .refine(
    (ref) =>
      validRef(ref) &&
      /^refs\/(?:heads|remotes\/origin)\//.test(ref) &&
      !ref.endsWith('/HEAD') &&
      !/^refs\/heads\/uuli\/[^/]+\//.test(ref) &&
      !hasToken(ref)
  );

export const revision = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('branch'), ref: branch, sha }),
  z.strictObject({
    kind: z.literal('remote'),
    branch: z.string().refine((value) => branch.safeParse('refs/heads/' + value).success),
    sha
  }),
  z.strictObject({
    kind: z.literal('pull'),
    number: z.number().int().positive().max(2147483647),
    sha
  }),
  z.strictObject({ kind: z.literal('commit'), sha })
]);
export type Revision = z.infer<typeof revision>;
export type BoundRevision = {
  selection: Revision;
  repository: string;
  parent?: string;
  repo?: string;
};

export function describeRevision(pin: Revision) {
  return pin.kind === 'remote'
    ? 'GitHub ' + pin.branch + ' @ ' + pin.sha
    : pin.kind === 'branch'
      ? pin.ref + ' @ ' + pin.sha
      : pin.kind === 'pull'
        ? 'PR #' + pin.number + ' @ ' + pin.sha
        : pin.sha;
}

const denied = () => new WorkflowError('permission_denied');
export function staleRevision() {
  return new WorkflowError(
    'worker_busy',
    'The selected revision changed or is unavailable.',
    'Check the latest revision. Use spawn_worker with refreshWorkerId for a new isolated copy. The previous copy is preserved.'
  );
}

// Resolve only the local object. Never let a revision expression or remote
// supplied by a provider reach Git.
export async function bindRevision(
  source: string,
  common: string,
  input: Revision,
  expected?: BoundRevision,
  git = { identity, inspect: inspectProjectGit, origin },
  parent = expected?.parent
): Promise<BoundRevision> {
  const selection = revision.parse(input);
  const repository = git.identity(source, common);
  if (expected && repository !== expected.repository) throw denied();
  let remote;
  const remoteSelection =
    selection.kind === 'remote' || selection.kind === 'pull' ? selection : undefined;
  if (remoteSelection) {
    if (!parent) throw denied();
    const repo = requireDiscovery(parent, source, remoteSelection, repository);
    if (
      (expected && (repo !== expected.repo || parent !== expected.parent)) ||
      (await git.origin(source)) !== repo
    )
      throw denied();
    remote = { repo, parent };
  }
  const ref = selection.kind === 'branch' ? selection.ref : selection.sha;
  const tip = await git.inspect(source, common, [
    '--no-replace-objects',
    'rev-parse',
    '--verify',
    ref + '^{commit}'
  ]);
  if (git.identity(source, common) !== repository) throw denied();
  if (tip?.trim() !== selection.sha) throw staleRevision();
  if (
    remote &&
    remoteSelection &&
    requireDiscovery(remote.parent, source, remoteSelection, repository) !== remote.repo
  )
    throw denied();
  return { selection, repository, ...remote };
}

export async function verifySelection(path: string, pin: BoundRevision) {
  const common = commonDir(path);
  if (!common || !pin.repository) throw denied();
  return bindRevision(path, common, pin.selection, pin);
}

export async function checkAssignment(
  tree: Worktree,
  pin: BoundRevision,
  head: string,
  git = { linked, previewHead, bindRevision }
) {
  if (!tree.identity || !git.linked(tree) || tree.initial !== pin.selection.sha) throw denied();
  await git.bindRevision(tree.source, tree.common, pin.selection, pin);
  if ((await git.previewHead(tree)) !== head || !git.linked(tree)) throw staleRevision();
}

export function staleInputs(task: Task, peers: Task[]) {
  return (
    task.workspace.inputs
      ?.filter((input) => {
        const current = peers.find((t) => t.id === input.workerId);
        return (
          !current ||
          !!current.workspace.supersededBy ||
          current.stage_attempt !== input.attempt ||
          current.workspace.snapshot?.commit !== input.commit
        );
      })
      .map((i) => i.workerId) ?? []
  );
}

export function reviewStep(step: Step) {
  return step.role === 'review' || step.role === 'verify';
}

export function refreshSource(step: Step, peers: Task[], runId: string) {
  const id = step.refreshWorkerId;
  if (!id) return;
  const prior = peers.find((t) => t.id === id);
  if (!prior || prior.run_id !== runId) throw new WorkflowError('worker_not_found');
  if (
    !['completed', 'failed'].includes(prior.status) ||
    prior.workspace.supersededBy ||
    prior.stage_attempt !== step.refreshAttempt ||
    step.dependsOn?.includes(id) ||
    step.sharedWithWorkerId ||
    step.resultsOnly ||
    step.replacesWorkerId ||
    (!step.revision && !step.fromWorkerId)
  )
    throw new WorkflowError(
      'worker_busy',
      'Refresh an idle assignment into a new working copy with an exact revision or a worker snapshot.'
    );
  return prior;
}
