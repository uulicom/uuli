export const errorCodes = [
  'envelope_missing',
  'envelope_exceeded',
  'worktree_create_failed',
  'git_merge_conflict',
  'git_merge_interrupted',
  'git_file_in_use',
  'git_access_denied',
  'provider_unavailable',
  'provider_quota',
  'provider_failed',
  'worker_not_found',
  'worker_busy',
  'permission_denied',
  'cancelled',
  'private_mode',
  'timeout'
] as const;
export type WorkflowCode = (typeof errorCodes)[number];
const explanations: Record<WorkflowCode, [string, string]> = {
  envelope_missing: [
    'This team needs your approval to start.',
    'Ask to start a team with spawn_worker. Wait for the user to review the scope.'
  ],
  envelope_exceeded: [
    'This change needs your approval.',
    'Wait for the updated team permissions or use the existing scope.'
  ],
  worktree_create_failed: [
    'The worker couldn’t open its working copy.',
    'Check the project and branch before retrying. Never overwrite another copy.'
  ],
  git_merge_conflict: [
    'Some edits overlap. The integration copy has the conflicting files.',
    'Send an integrator to the shared integration checkout to resolve Git conflicts and check the result.'
  ],
  git_merge_interrupted: [
    'A merge stopped partway, and files have changed since.',
    'Wait for the person to review their edits in the team’s Diff. Never edit, resume or undo it yourself.'
  ],
  git_file_in_use: [
    'Another app is using a file this merge needs. Nothing was merged.',
    'Ask the person to close the file, then retry the merge.'
  ],
  git_access_denied: [
    'This computer denied write access to the project. Nothing was merged.',
    'Ask the person to check the folder permissions. Never work around them.'
  ],
  provider_unavailable: [
    'The selected AI is unavailable.',
    'Check the connection or choose another approved provider.'
  ],
  provider_quota: [
    'This AI has reached its usage limit.',
    'Wait for the reset or spawn a replacement using another approved provider.'
  ],
  provider_failed: [
    'The AI stopped before finishing.',
    'Inspect the last message. Retry with message_worker or choose another approved provider.'
  ],
  worker_not_found: [
    'That worker isn’t part of this team.',
    'Check worker IDs with check_workers.'
  ],
  worker_busy: [
    'This working copy is in use.',
    'Wait for the current turn or start a separate working copy.'
  ],
  permission_denied: [
    'The approved access no longer covers this action.',
    'Check the project, worker, and access settings. Never bypass a user decision.'
  ],
  cancelled: ['This work stopped.', 'Respect the stop. Wait for a new request.'],
  private_mode: [
    'Work is paused in Private Mode.',
    'Wait for the person to turn off Private Mode.'
  ],
  timeout: [
    'The worker ran out of time.',
    'Inspect the last result before retrying in the same working copy.'
  ]
};
export class WorkflowError extends Error {
  code: WorkflowCode;
  userMessage: string;
  modelHint: string;
  /** Paths for the person’s own review. Never part of a stored receipt. */
  files?: string[];
  constructor(
    code: WorkflowCode,
    userMessage = explanations[code][0],
    modelHint = explanations[code][1]
  ) {
    super(userMessage);
    this.name = 'WorkflowError';
    this.code = code;
    this.userMessage = userMessage;
    this.modelHint = modelHint;
  }
  toJSON() {
    const { code, userMessage, modelHint } = this;
    return { code, userMessage, modelHint };
  }
}
export function failure(error: unknown, code: WorkflowCode = 'provider_failed') {
  if (error instanceof WorkflowError) return error;
  if (error instanceof Error && error.name === 'TimeoutError') return new WorkflowError('timeout');
  if (error instanceof Error && error.name === 'AbortError') return new WorkflowError('cancelled');
  return new WorkflowError(code);
}
