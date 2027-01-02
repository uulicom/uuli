// Problems a person can act on. Everything else stays a plain refusal.
export type WorktreeProblem =
  | 'locked'
  | 'denied'
  | 'busy'
  | 'edited'
  | 'interrupted'
  | 'paths'
  /** Something changed after the person's review. */
  | 'stale'
  /** A cleanup stopped and its folder could not get its own name back. */
  | 'moved';
export class WorktreeIssue extends Error {
  kind: WorktreeProblem;
  files: string[];
  constructor(kind: WorktreeProblem, files: string[] = []) {
    super('Git checkout needs attention: ' + kind);
    this.name = 'WorktreeIssue';
    this.kind = kind;
    this.files = files;
  }
}
