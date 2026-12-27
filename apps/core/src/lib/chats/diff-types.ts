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
  revision: string;
}
export interface DiffPage {
  remote?: string;
  members?: { id: string; name: string }[];
  git: boolean;
  base: string | null;
  turns: DiffTurn[];
  files: DiffFile[];
  total: number;
  added: number;
  removed: number;
}
export interface ReviewLine {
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
