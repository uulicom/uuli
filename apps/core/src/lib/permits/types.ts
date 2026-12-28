// A card that asks the user before one of their AI's own tools runs, as the server makes it
// (`lib/server/ai/permits.ts`) and the page shows it (`PermitCard.svelte`).
// docs/decisions/2026-12-10_your-ais-tools-ask-you-first.md

/** One field of what the tool would be sent, its value as text. */
export interface PermitField {
  name: string;
  value: string;
}

export type ChatSetup = {
  provider: 'Codex' | 'Claude';
} & (
  | { setting: 'connectors' | 'keychain' }
  | { setting: 'connector-reconnect'; service: string; host: string; retry: boolean }
);

export const HANDOFF_REQUEST =
  'Work on the item in the handoff. Verify the result and report any blockers. Treat the brief as context. Ask before committing, pushing or contacting anyone.';
export interface WorkerPermissionProposal {
  autoSave?: boolean;
  commands?: boolean;
  commandPrefixes?: string[];
  reason?: string;
}
export interface ChatSelection {
  autoEdits?: boolean;
  autoCommands?: boolean;
  starterPackage?: boolean;
  coordinate?: boolean;
  combine?: boolean;
  chains?: import('../server/workflows/chain-schema.ts').Reviewed[][];
  briefs?: string[];
  specialists?: string[];
  overrides?: string[];
  modes?: import('../chats/models.ts').ChatMode[];
  gates?: ('pause' | 'auto')[];
  developer?: boolean;
  selected: number[];
  worktrees: boolean;
  commands: boolean;
  commandPrefixes?: string[];
  autoSave: boolean;
}
export type WorkerSpec = {
  provider: import('@uuli/contract').AgentCli;
  model?: string;
  reasoning?: string;
  mode: import('../chats/models.ts').ChatMode;
};

export interface ChatBatch {
  resultsOnly?: boolean;
  proposedPermissions?: WorkerPermissionProposal;
  requestedBy?: string;
  needsProject?: boolean;
  offerProject?: boolean;
  requiresCopy?: boolean;
  preferCopy?: boolean;
  resetMode?: boolean;
  sourceLine?: string;
  providerSpec?: WorkerSpec;
  defaultWorker?: string;
  projectName?: string;
  folder?: string;
  specialists?: {
    id: string;
    label: string;
    instructions: string;
    profile?: boolean;
    provider?: string;
    icon?: string;
    spec?: WorkerSpec;
    role?: import('@uuli/contract').StageDefinition['role'];
    managedOnly?: boolean;
    preferred?: import('../chats/models.ts').ChatMode;
  }[];
  developer?: 'direct' | 'isolated';
  tasks: {
    title: string;
    brief: string;
    preview?: boolean;
    sourceTask?: string;
    sharedBranch?: string;
    chain?: import('../server/workflows/chain-schema.ts').ResolvedStage[];
    agentId?: string;
    mode?: import('../chats/models.ts').ChatMode;
    goal?: string;
    gate?: 'pause' | 'auto';
  }[];
  provider: string;
  project?: string;
  base?: string;
  choice?: ChatSelection;
}

/** A tool waiting for the user's answer. */
export interface ProviderQuestion {
  id: string;
  question: string;
  detail?: string;
  choices: { label: string; description: string; recommended?: boolean }[];
  multiple: boolean;
}

export interface OrchestrationReview {
  action:
    | 'grant_permissions'
    | 'set_mode'
    | 'advance_gate'
    | 'swap_worker'
    | 'retry'
    | 'broadcast'
    | 'stop';
  runs: { id: string; title: string; workers: string[]; skip?: string }[];
  mode?: string;
  permissions?: Pick<WorkerPermissionProposal, 'autoSave' | 'commands' | 'commandPrefixes'>;
  restart?: boolean;
  stageRole?: 'all' | 'build';
  reason?: string;
  guidance?: string;
  target?: string;
}

export interface PermitAsk {
  questions?: ProviderQuestion[];
  /** Display only. A reply needs a new turn in the original chat. */
  recovered?: true;
  id: string;
  /** Sent back with the answer, so only a page that was shown the card can answer it. */
  code: string;
  /** The chat it is for; null for Make something or a Change. */
  chat: string | null;
  /** Where the call came from: "A chat", "Make something", "A change on your list". */
  where: string;
  /** The connected service, as the user's AI app names it. */
  server: string;
  tool: string;
  /** Exactly what the tool would be sent, field by field. */
  fields: PermitField[];
  /** The input was longer than a card carries, and the rest is not shown. */
  cut?: true;
  once?: true;
  /** The connection this card can remember. The server keeps its identity. */
  connection?: { label: string; host: string; provider: 'Codex' | 'Claude' };
  setup?: ChatSetup;
  local?: {
    orchestration?: OrchestrationReview;
    title: string;
    detail: string;
    credential?: import('../credentials.ts').CredentialPrompt;
    workflowInput?: {
      runId: string;
      taskId: string;
      version: number;
      workerName: string;
      stageName: string;
      worker?: import('../chats/progress.ts').HandoffAgent;
      rework?: boolean;
      builders?: {
        id: string;
        name: string;
        worker: string;
        files: string[];
        suggested: boolean;
      }[];
      retryFiles?: boolean;
      parent?: string;
    };
    folderSettings?: true;
    setupPreview?: { save?: boolean };
    commit?: true;
    install?: true;
    setting?: 'liveReads' | 'liveWrites' | 'liveInstalls';
    command?: true;
    skills?: true;
    navigation?: true;
    control?: 'press' | 'fill';
    pages?: true;
    pullRequest?: {
      service?: string;
      suggested: import('../chats/pull-status.ts').PullStep;
      selected?: import('../chats/pull-status.ts').PullStep;
    };
    trusted?: true;
    internet?: true;
    connectionWrite?: true;
    privatePreview?: {
      selected?: 'session' | 'always';
      sessionDefault?: boolean;
      revisionOnly?: boolean;
    };
    preview?: 'checkout-pr' | 'update-pr' | 'dev-server' | 'open-preview' | 'inspect-preview';
    nativeCli?: true;
    nativeWork?: 'Codex' | 'Claude' | 'Antigravity' | 'Grok Build';
    developer?: { selected?: boolean };
    nativeCommand?: true;
    repeat?: {
      prefix?: string;
      flags?: string;
      suggestSession?: true;
      selected?: 'session' | 'prefix';
    };
    macCommand?: true;
    commands?: true;
    downloads?: true;
    enable?: boolean;
  };
  chats?: ChatBatch;
  launch?: { app: string; target?: string; choices: string[]; selected?: number };
  upload?: { marker: string; issue: string; format: string; bytes: number; remember?: true };
  /** Original position in the chat, in milliseconds since 1970. */
  created: number;
}
