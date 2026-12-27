import type { ApprovedAction, ConfigSource } from './repo-config.ts';
export interface Workspace {
  name: string;
  path: string;
  actions: ApprovedAction[];
  pending: boolean;
  registration?: string;
  sessionOnly?: boolean;
  config?: ConfigSource;
  copy?: { path: string; branch?: string; source?: ConfigSource; problem?: string };
  companions?: { id: string; name: string; path: string; linked: boolean; ref?: string }[];
  bases?: { ref: string; sha: string }[];
  source?: { token: string; branch: string; sha: string; files: string[]; skipped: number };
  token?: string;
  stack?: {
    branch: string;
    parent: string;
    project: string;
    head: string;
    onto: string;
    affected: boolean;
    active: boolean;
  }[];
  conflict?: StackConflict;
}
export type StackConflict = { chat: string; branch: string; parent: string; files: string[] };
export type WorkspaceResult =
  | { ok: true; view?: Workspace }
  | {
      ok: false;
      message: string;
      conflict?: StackConflict;
      chooseProject?: boolean;
      targets?: { path: string; id: string }[];
    };
