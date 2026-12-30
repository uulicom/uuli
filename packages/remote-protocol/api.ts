// Shared boundary between the native transport, desktop and phone.
import type { RepoAction, TerminalAction, WorkbenchResult } from './workbench.ts';
export type * from './workbench.ts';
export type Mode = 'off' | 'relay' | 'prefer-direct' | 'direct';
export type Transport = 'relay' | 'direct';
export type Direct = { url: string; pin: string }; // https://host:port and base64url SHA-256 of DER
export type Peer = {
  deviceId: string;
  label: string;
  identityPubKey: string;
  dhPubKey: string;
  direct?: Direct;
};
export type Status = {
  deviceId: string;
  signedIn: boolean;
  mode: Mode;
  relayOnline: boolean;
  peers: (Peer & { connected: boolean; transport?: Transport; lastSeenAt?: number })[];
  pending?: { label: string; code: string; deviceId: string };
  error?: string;
};
export type Media = { filename: string; mimeType: string; bytes: Uint8Array };
export type UploadPart = { id: string; offset: number; total: number };
export type UploadProgress = (received: number, total: number) => void;
export class UploadInterrupted extends Error {}
export type Chat = {
  chatId: string;
  title: string;
  folder?: string;
  agent?: string;
  parentChatId?: string;
};
export type PhoneMedia = {
  artifact?: { line: string; index: number; id?: string };
  id: string;
  name: string;
  mime: string;
  size?: number;
};
export type AlertMode = 'off' | 'decisions' | 'grouped' | 'all';
export type AlertRoute = { handle: string; group: string; quiet: boolean; ttl?: number };
export type QuietHours = { start: string; end: string };
export type AlertSettings = {
  zone: string;
  quiet: QuietHours | null;
  pausedUntil: number;
};
export type Inbox = AlertSettings & {
  replies: { chatId: string; item: string; count: number }[];
  total: number;
  runs: { chatId: string; runId: string; muted: boolean }[];
  handles: string[];
  retired: string[];
  mode?: AlertMode;
  primary: boolean;
  devices: number;
};
export type Message = {
  replyId?: string;
  role: 'user' | 'assistant';
  agent?: string | null;
  text: string;
  media?: PhoneMedia[];
  updates?: string[];
};
export type FolderSetup = {
  folderPath: string;
  revision: string;
  canEnable: boolean;
  project?: string;
  connectionsOff?: boolean;
};
export type Folder = { id: string; name: string; parent?: string };
export type PickModel = { profile: string; model: string; effort: string };
export type NewChat = { folder?: string; agent?: string; choice?: PickModel; task?: string };
export type PhoneAgent = {
  id: string;
  name: string;
  icon: string;
  summary: string;
  folder?: string;
  choice: PickModel;
};
export type PhoneProfile = {
  id: string;
  name: string;
  provider: string;
  limited?: boolean;
  needsLogin?: boolean;
  model: string;
  effort: string;
  models: { id: string; label?: string; efforts: string[]; defaultEffort: string }[];
};
export type PhoneMode = 'plan' | 'ask' | 'edits' | 'approve' | 'auto';
export type PhoneProject = { id: string; name: string; code: boolean };
export type ChatSettings = { mode: PhoneMode; project?: PhoneProject };
export type PhoneWorkspace = ChatSettings & {
  revision: string;
  provider: string;
  modes: PhoneMode[];
  scope: { session?: string; project?: string; direct?: boolean; downloads: boolean };
  projects: PhoneProject[];
  more: boolean;
};
export type WorkspaceChange =
  | { action: 'mode'; mode: PhoneMode }
  | { action: 'link'; id: string }
  | { action: 'create'; name: string };
export type PhoneOptions = {
  truncated?: boolean;
  canCreateChat?: boolean;
  settings?: ChatSettings;
  profiles: PhoneProfile[];
  primary: string;
  choice?: PickModel;
  agents: PhoneAgent[];
  folders: Folder[];
};
export type PhoneRun = {
  runId?: string;
  parentChatId?: string;
  started?: number;
  finished?: number;
  step?: number;
  total?: number;
  taskStatus?: string;
  agentId?: string;
  agentIcon?: string;
  chatId: string;
  title: string;
  status: string;
  stage?: string;
  agent?: string;
};
export type TeamStep = {
  taskId: string;
  stage: string;
  agent: string;
  agentId?: string;
  agentIcon?: string;
  attempt: number;
  status: string;
  chatId?: string;
  summary?: string;
  files?: number;
  started?: number;
  finished?: number;
};
export type TeamChat = {
  run: PhoneRun & { runId: string; parentChatId: string };
  steps: TeamStep[];
  messages: { from: string; to: string; text: string; at: number }[];
  partial?: true;
};
export type PhoneTask = {
  id: string;
  title: string;
  group: 'requests' | 'today' | 'upcoming' | 'waiting' | 'completed';
  priority: number;
  due?: string;
  who?: string;
  unsure?: boolean;
  dismissed?: boolean;
};
export type PhoneDay = {
  day: string;
  today: string;
  now: string;
  zone: string;
  moments: { at: string; title: string; source: string; event: boolean; minutes?: number }[];
  attention: PhoneTask[];
  watching: boolean;
  paused: boolean;
};
export type TaskChange =
  | { action: 'commit' | 'dismiss' | 'done' | 'reopen' | 'yours' }
  | { action: 'due'; date: string | null }
  | { action: 'priority'; priority: -1 | 0 | 1 }
  | { action: 'note'; text: string };
export type Permit = {
  approvalId: string;
  chatId: string;
  title: string;
  detail: string;
  review?: 'desktop';
  proposal?: 'commit' | 'pull';
  fields?: { name: string; value: string }[];
  choices?: { label: string; confirm?: string }[];
  decline?: string;
  questions?: {
    question: string;
    detail?: string;
    multiple: boolean;
    choices: { label: string; description: string; recommended?: boolean }[];
  }[];
};
export type TreeChoice = 'keep' | 'trash' | 'permanent';
export type DeleteReview = {
  revision: string;
  trees: { name: string; active: boolean; dirty?: boolean; orphan?: boolean; reason?: string }[];
};
export type RowDelta<T> = { base: string; revision?: string; rows?: (number | T)[] };
export type ListDelta = { chats: RowDelta<Chat>; folders: RowDelta<Folder> };
export type PageVersion = {
  id: string;
  line: string;
  index: number;
  version: number;
  title: string;
};
export type Artifact = {
  familyId?: string;
  id: string;
  chatId: string;
  title: string;
  live: boolean;
  saved: string;
};
export type ArtifactEdit = { key: string; value?: string };
export type ArtifactState = { revision: number; values: Record<string, string> };
export type ArtifactAction =
  | { type: 'artifacts.list' }
  | {
      type: 'artifacts.save';
      id?: string;
      chatId: string;
      line: string;
      index: number;
      title?: string;
    }
  | { type: 'artifacts.versions'; chatId: string; line: string; index: number }
  | {
      type: 'artifacts.draft';
      chatId: string;
      line: string;
      index: number;
      id: string;
      offset: number;
    }
  | {
      type: 'artifacts.export';
      chatId: string;
      line: string;
      index: number;
      id: string;
      confirmed: true;
    }
  | {
      type: 'artifacts.project';
      chatId: string;
      line: string;
      index: number;
      id: string;
      confirmed: true;
      name: string;
    }
  | { type: 'artifacts.read'; chatId: string; id: string; offset: number }
  | { type: 'artifacts.sync'; chatId: string; id: string; revision: number; edits: ArtifactEdit[] }
  | { type: 'artifacts.remove'; chatId: string; id: string };
export type PhoneAwake = {
  mode: 'timed' | 'until' | 'while-working' | 'indefinite' | null;
  startedAtMs: number | null;
  endsAtMs: number | null;
  minBatteryPercent: number | null;
};
export type AwakeAction =
  | { type: 'awake.reminders'; hour: boolean; final: boolean }
  | { type: 'awake.status' }
  | ({
      type: 'awake.change';
      review: string;
      confirmed: true;
    } & ({ operation: 'start' | 'extend'; seconds: 1800 | 3600 | 14400 } | { operation: 'stop' }));
export type Action =
  | AwakeAction
  | RepoAction
  | TerminalAction
  | ArtifactAction
  | { type: 'chats.list'; known?: { chats: string; folders: string } }
  | { type: 'chats.reviewDelete'; chatId: string; confirmedIds: string[] }
  | {
      type: 'chats.delete';
      chatId: string;
      confirmedIds: string[];
      cleanup?: { revision: string; choices: TreeChoice[] };
    }
  | { type: 'chat.retain'; chatId: string }
  | { type: 'chats.read'; chatId: string; known?: string }
  | { type: 'chats.send'; chatId?: string; text: string; setup?: NewChat }
  | { type: 'media.read'; chatId: string; mediaId: string; offset: number; page?: number }
  | { type: 'folders.create'; name: string; parent?: string }
  | { type: 'folders.setup'; folderId: string; chatId?: string }
  | {
      type: 'folders.configure';
      folderId: string;
      chatId: string;
      revision: string;
      change: { action: 'create'; name: string } | { action: 'enable'; confirmed: true };
    }
  | { type: 'chats.create'; setup: NewChat }
  | { type: 'workspace.read'; chatId: string; search?: string; offset?: number }
  | { type: 'workspace.change'; chatId: string; revision: string; change: WorkspaceChange }
  | { type: 'options.read'; chatId?: string }
  | { type: 'agents.portrait'; id: string; icon: string }
  | { type: 'models.set'; chatId: string; choice: PickModel | null }
  | { type: 'day.read'; day?: string }
  | { type: 'day.pause'; minutes: 15 | 30 | 60 | 0 }
  | { type: 'tasks.board' }
  | { type: 'tasks.detail'; id: string }
  | { type: 'tasks.change'; id: string; change: TaskChange }
  | { type: 'capture'; kind: 'task' | 'note'; text: string; due?: string }
  | {
      type: 'alerts.set';
      mode: AlertMode;
      refresh?: true;
      sandboxToken?: string;
      previewKey?: string;
    }
  | { type: 'alerts.inbox' }
  | { type: 'alerts.quiet'; hours: QuietHours | null }
  | { type: 'alerts.pause'; paused: boolean }
  | { type: 'alerts.primary' }
  | { type: 'alerts.mute'; chatId: string; runId: string; muted: boolean }
  | { type: 'alerts.test' }
  | { type: 'alerts.activity'; token: string; chatId?: string }
  | { type: 'alerts.open'; handle: string }
  | { type: 'alerts.seen'; item: string }
  | { type: 'permits.list'; watch?: true }
  | {
      type: 'permits.decide';
      approvalId: string;
      chatId: string;
      decision: 'allow' | 'deny';
      proposalRevision?: string;
      choice?: number;
      confirmed?: true;
      replies?: string[][];
    }
  | { type: 'cancel_turn'; chatId: string; stopLine?: string }
  | { type: 'workflows.status'; known?: string }
  | { type: 'workflows.team'; runId: string; known?: string }
  | { type: 'tasks.list' }
  | { type: 'revoke_device' };
export type Result = WorkbenchResult & {
  artifacts?: Artifact[];
  versions?: PageVersion[];
  artifactPart?: { text: string; next?: number };
  artifactState?: ArtifactState;
  artifactConflict?: boolean;
  incrementalChats?: true;
  listDelta?: ListDelta;
  messageDelta?: RowDelta<Message>;
  canKeepAwake?: true;
  timerReminder?: true;
  awake?: PhoneAwake & { review: string; reminders?: { hour: boolean; final: boolean } };
  alerts?: boolean;
  hasInbox?: true;
  inbox?: Inbox;
  sandboxPush?: boolean;
  canTestPush?: boolean;
  alertItem?: string;
  liveApprovals?: true;
  workspace?: PhoneWorkspace;
  issue?: string;
  portrait?: string;
  agent?: string;
  chunk?: string;
  size?: number;
  pages?: number;
  options?: PhoneOptions;
  folders?: Folder[];
  day?: PhoneDay;
  board?: PhoneTask[];
  notes?: string[];
  related?: Chat[];
  runs?: PhoneRun[];
  runsRevision?: string;
  teamRunId?: string;
  team?: TeamChat;
  teamRevision?: string;
  saved?: 'created' | 'existing' | 'changed' | 'held';
  stopLine?: string;
  canCreateFolder?: true;
  createdFolder?: Folder;
  setupFolderId?: string;
  folderSetup?: FolderSetup;
  canDeleteChats?: boolean;
  deleteReview?: DeleteReview;
  cleanupWarning?: string;
  deletedChatIds?: string[];
  chats?: Chat[];
  messages?: Message[];
  chatId?: string;
  permits?: Permit[];
  tasks?: string[];
  workflows?: string[];
  queueDepth?: number;
  queued?: boolean;
};
export type Progress = {
  inboxChanged?: true;
  listDelta?: ListDelta;
  chatList?: { chats: Chat[]; folders: Folder[] };
  queueDepth?: number;
  updates?: string[];
  stopLine?: string;
  done?: boolean;
  chatId: string;
  text?: string;
  step?: string;
  permit?: Permit;
  // Full, current inbox for clients that opted in, including removals.
  permits?: Permit[];
}; // text is accumulated
export type Socket = {
  blobToken?: string;
  bindUploads?(peer: Peer): void;
  takeBlob?(blobId: string): Uint8Array;
  send(data: string): void;
  close(): void;
};
export type Handlers = { message(data: string): void; closed(): void };
// Report an explicit 401 separately from a temporary loss of connectivity.
export class SignInRequired extends Error {}
export type IO = {
  request(
    url: string,
    options: { method: string; token?: string; body?: Uint8Array; pin?: string; part?: UploadPart }
  ): Promise<Uint8Array>; // throw on non-2xx. Content-Type JSON except PUT octet stream
  connect(
    url: string,
    options: { token?: string; pin?: string },
    handlers: Handlers
  ): Promise<Socket>;
};
export type RemoteOptions = {
  kind: 'mobile' | 'desktop';
  label: string;
  io: IO;
  mode: Mode;
  relayUrl?: string;
  authUrl?: string;
  load(): Promise<string | null>;
  save(state: string): Promise<void>; // OS secure storage
  changed(status: Status): void;
  progress?(p: Progress): void;
  active?(): boolean;
  action?(
    action: Action,
    files: Media[],
    progress: (p: Progress) => void,
    peer: Peer
  ): Promise<Result>;
  // called before any outgoing HTTP, WS open or WS frame. Throw to deny.
  record?<T>(
    event: 'session' | 'frame' | 'blob' | 'push' | 'account',
    bytes: number,
    via: Transport,
    send: () => Promise<T>
  ): Promise<T>;
  generateIdentity?(): Promise<{ signingKey: string; dhKey: string }>;
  direct?: Direct;
  offlineDrops?: boolean;
};
