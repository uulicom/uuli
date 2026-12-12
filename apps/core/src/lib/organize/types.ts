// What the Organize page and the server say to each other. Paths never reach
// the page: files and groups travel by id, and names a guardrail hides are
// left out.

/** What Uuli can do with a group: move it into a folder, or put it in the Trash. */
export interface ActionView {
  kind: 'move' | 'trash';
  /** The button's words: "Move to Documents/Tidewick", "Move to Trash". */
  label: string;
  /** Where the files go, relative to home: "Documents/Tidewick". Absent for the Trash. */
  dest?: string;
}

export interface FileView {
  id: string;
  /** The file's name, or null when a guardrail keeps it private. */
  name: string | null;
  /** "pdf", "mov": lets a private file still say what kind it is. */
  ext: string;
  /** The folder it sits in, relative to home: "Downloads". */
  folder: string;
  bytes: number;
  modified: string;
}

export interface GroupView {
  id: string;
  kind: GroupKind;
  title: string;
  reason: string;
  count: number;
  bytes: number;
  /** Up to three file names, none of them private. */
  examples: string[];
  /** How many files in the group a guardrail keeps private. */
  privateCount: number;
  /** The suggested action first, then the alternative. Skip is always there and not listed. */
  actions: ActionView[];
  files: FileView[];
}

export type GroupKind =
  'duplicates' | 'installers' | 'old-versions' | 'old-media' | 'topic' | 'screenshots';

export interface PlanView {
  /** Which plan this is: an approval names it, so a plan rebuilt since moves nothing. */
  planId: string;
  at: string;
  /** The everyday folders looked at, relative to home. */
  folders: string[];
  /** How much the groups that may go to the Trash hold together. */
  freeable: number;
  groups: GroupView[];
  /** Files left alone and why, counts only. */
  skipped: { cloud: number; unchecked: number; recent: number };
}

/**
 * The person's yes to one group: the plan they saw, the group, the action and
 * exactly the files to act on. Nothing else moves.
 */
export interface Approval {
  planId: string;
  groupId: string;
  action: ActionView['kind'];
  fileIds: string[];
}

export interface SkippedFile {
  id: string;
  name: string | null;
  reason: 'missing' | 'changed' | 'cloud' | 'unchecked' | 'open' | 'locked' | 'failed' | 'outside';
}

export interface ApplyResult {
  ok: boolean;
  message?: string;
  batchId?: string;
  done: number;
  bytes: number;
  skipped: SkippedFile[];
}

export interface UndoResult {
  ok: boolean;
  message?: string;
  restored: number;
  /**
   * Files that could not come back: the original place is taken, the file is gone, or a draft
   * was changed since Uuli wrote it.
   */
  refused: { name: string | null; reason: 'taken' | 'gone' | 'failed' | 'edited' }[];
}

export interface JournalBatch {
  id: string;
  at: string;
  title: string;
  /** `write` is a draft Uuli wrote; Organize writes only moves and the Trash. */
  action: 'move' | 'trash' | 'write';
  /** "Documents/Tidewick", "Trash" or "Uuli Drafts". */
  where: string;
  count: number;
  bytes: number;
  undone: boolean;
  /** Set when an undo brought back only some files. */
  undoneCount?: number;
}
