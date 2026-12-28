export type DiffScope = 'working' | 'branch' | 'turn';
export interface DiffTurn {
  turnId: string;
  createdAt: string;
  added: number;
  removed: number;
  filesChanged: number;
}
export interface DiffFile {
  path: string;
  status: 'M' | 'A' | 'D' | 'U';
  added: number;
  removed: number;
  staged: boolean;
  unstaged: boolean;
  binary: boolean;
  truncated?: boolean;
  revision: string;
}
export interface DiffPage {
  git: boolean;
  base: string | null;
  turns: DiffTurn[];
  files: DiffFile[];
  total: number;
  added: number;
  removed: number;
}
export interface ReviewLine {
  continuation?: true;
  op: ' ' | '+' | '-' | '…';
  text: string;
  old: number | null;
  new: number | null;
}
export interface DiffDetail {
  lines: ReviewLine[];
  beforeImage?: string;
  afterImage?: string;
  binary: boolean;
  truncated: boolean;
}
export interface RevertPreview {
  files: { path: string; status: 'M' | 'A' | 'D'; manual: boolean }[];
  revision: string;
}

export type RepoAction =
  | {
      type: 'repo.changes';
      chatId: string;
      scope: DiffScope;
      approvalId?: string;
      turnId?: string;
      focus?: string;
      offset?: number;
    }
  | {
      type: 'repo.diff';
      chatId: string;
      scope: DiffScope;
      approvalId?: string;
      turnId?: string;
      path: string;
      revision: string;
      offset?: number;
    }
  | { type: 'repo.files'; chatId: string; directory?: string; search?: string; offset?: number }
  | { type: 'repo.read'; chatId: string; path: string; revision?: string; offset?: number }
  | {
      type: 'repo.change';
      chatId: string;
      path: string;
      revision: string;
      action: 'stage' | 'unstage' | 'discard';
      confirm: true;
    }
  | { type: 'repo.revert'; chatId: string; turnId: string; revision?: string; confirm?: true };
export type TerminalAction =
  | { type: 'terminal.challenge'; chatId: string }
  | {
      type: 'terminal.start';
      chatId: string;
      challenge: string;
      publicKey: string;
      signature: string;
    }
  | { type: 'terminal.cancel'; chatId: string; challenge: string }
  | {
      type: 'terminal.read';
      chatId: string;
      tab?: string;
      since?: number;
      size?: { cols: number; rows: number };
    }
  | { type: 'terminal.control'; chatId: string; tab: string }
  | {
      type: 'terminal.write';
      chatId: string;
      tab: string;
      grant: string;
      seq: number;
      data: string;
    }
  | { type: 'terminal.end'; chatId: string; tab: string; grant: string; seq: number }
  | { type: 'terminal.release'; chatId: string; tab: string };
export type TerminalSnapshot = {
  canStart?: boolean;
  managed?: boolean;
  ended?: boolean;
  challenge?: string;
  launch?: 'pending' | 'starting' | 'ready' | 'denied' | 'unavailable';
  launchTab?: string;
  tabs: { id: string; title: string; cols: number; rows: number; alive: boolean }[];
  tab?: string;
  next?: number;
  reset?: boolean;
  data?: string;
  exitCode?: number;
  pending?: boolean;
  grant?: string;
  expires?: number;
  denied?: boolean;
  seq?: number;
};
export type WorkbenchResult = {
  repository?: boolean;
  repoTurn?: DiffTurn;
  repoChanges?: DiffPage & {
    scope: DiffScope;
    proposal?: { approvalId: string; revision: string; kind: 'commit' | 'pull' };
    branch?: string;
    writable: boolean;
    next?: number;
    turnId?: string;
  };
  repoDiff?: DiffDetail & { next?: number };
  repoFiles?: { entries: { path: string; directory: boolean; changed?: boolean }[]; next?: number };
  repoSource?: { text: string; revision: string; next?: number; truncated: boolean };
  repoRevert?: RevertPreview;
  terminal?: TerminalSnapshot;
};
