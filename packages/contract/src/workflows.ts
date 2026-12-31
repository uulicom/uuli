import type { AgentCli } from './index.ts';

export type WorkspaceMode = 'new_worktree' | 'shared_worktree' | 'attach_pr_or_branch';
export type StageInteraction = 'collaborate' | 'autonomous';
export type StageGate = 'pause' | 'auto';
export type StageParallelism = 'single' | 'fan_out';
export type StageRole = 'pm' | 'plan' | 'build' | 'review' | 'verify' | 'research' | 'custom';

export interface SpecialistTarget {
  profileId?: string;
  cli: AgentCli;
  model?: string;
  effort?: string;
  mode: 'plan' | 'ask' | 'edits' | 'approve' | 'auto';
}

interface Definition {
  id: string;
  name: string;
  slug: string;
  scope: 'global' | 'folder';
  folderId?: string | null;
  builtin?: boolean;
  createdAt: string;
  updatedAt: string;
}

export type ConnectionPolicy = 'none' | 'read_only' | 'follow_folder';
export interface AgentDefinition extends Definition {
  connections?: { defaultAccess: ConnectionPolicy; byKind?: Record<string, ConnectionPolicy> };
  role: StageRole;
  icon: string;
  summary: string;
  instructions: string;
  personality?: string;
  target: SpecialistTarget;
}

export interface WorkspacePolicy {
  mode: WorkspaceMode;
  base?: 'auto' | 'main' | 'local' | 'head' | 'branch';
  fromStageId?: string;
  targetRef?: string;
}

export interface ReviewLoopPolicy {
  on: 'blocking_findings';
  backToStageId: string;
  maxLoops?: number;
}

export interface StageDefinition {
  // Omitted on sequential workflows. An empty list marks the start of a graph.
  dependsOn?: string[];
  forEach?: { max: number; concurrency: number };
  integrate?: boolean;
  revisions?: number;
  id: string;
  name: string;
  role: StageRole;
  agentId?: string;
  agentIds?: string[];
  targetOverride?: Partial<SpecialistTarget>;
  interaction: StageInteraction;
  goal: string;
  artifactName?: string;
  parallelism: StageParallelism;
  workspace: WorkspacePolicy;
  gate: StageGate;
  briefTemplate: string;
  loop?: ReviewLoopPolicy;
}

export interface WorkflowDefinition extends Definition {
  description: string;
  softTokenAlert?: number;
  stages: StageDefinition[];
}

export interface RunSourceRef {
  kind: 'linear' | 'github_pr' | 'github_issue' | 'uuli_task' | 'manual';
  id: string;
  label: string;
  url?: string;
}

export interface BuildSlice {
  id: string;
  title: string;
  brief: string;
  agentId?: string;
  scopePaths?: string[];
  acceptanceCriteria?: string[];
  wave?: number;
}

export interface StageArtifact {
  stageId: string;
  name: string;
  title: string;
  content: string;
  alignedByUser?: boolean;
  approvedAt?: string;
}

type CommonStatus =
  | 'aligning'
  | 'waiting_alignment'
  | 'running'
  | 'paused_quota'
  | 'interrupted'
  | 'completed'
  | 'cancelled'
  | 'failed';

export type RunStatus = CommonStatus | 'draft' | 'waiting_gate' | 'needs_user';
export type TaskStatus = CommonStatus | 'queued' | 'waiting_orchestrator' | 'waiting_user';

export interface HandoffFinding {
  owner?: string;
  id: string;
  severity: 'blocking' | 'suggestion';
  file?: string;
  line?: number;
  summary: string;
  raisedBy: string[];
  resolution?: { status: 'fixed' | 'deferred'; note?: string };
}

export interface UsageSummary {
  requests: number;
  tokens: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  durationMs: number;
}

export interface HandoffReceipt {
  parentAction?: 'request_mac_command' | 'pull_request' | 'commit';
  items?: { title: string; brief: string }[];
  guidance?: string;
  options?: { label: string; description?: string; recommended?: boolean }[];
  outcome: 'completed' | 'findings' | 'blocked' | 'failed';
  summary: string;
  branch?: string;
  worktreePath?: string;
  commits: { sha: string; subject: string }[];
  changedFiles: { path: string; added?: number; removed?: number }[];
  checks: { name: string; passed: boolean; detail?: string; source?: 'observed' | 'reported' }[];
  previewUrls: { name: string; url: string }[];
  pullRequest?: { number: number; url: string; state: string };
  findings?: HandoffFinding[];
}

export interface WorkerEscalation {
  id: string;
  taskId: string;
  kind: 'blocker' | 'question' | 'approval' | 'decision';
  summary: string;
  detail: string;
  options?: { label: string; description?: string }[];
  handledBy: 'pending' | 'orchestrator' | 'user';
  resolution?: string;
  createdAt: string;
  resolvedAt?: string;
}

export interface WorkflowAttribution {
  chatId?: string;
  workflowId?: string;
  runId?: string;
  stageId?: string;
  taskId?: string;
  agentId?: string;
  stageAttempt?: number;
}
