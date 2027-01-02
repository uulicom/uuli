// @uuli/platform: what Uuli does differently on each operating system, in one
// place. The funnel and the core import it; it imports neither.
export {
  available,
  capabilities,
  FEATURE_IDS,
  type Capabilities,
  type Capability,
  type FeatureId
} from './capabilities.ts';
export { os, machine, osOf, machineOf, osName, type Os, type Machine } from './os.ts';
export { windowsImage, windowsPdfPreview } from './actions/media-windows.ts';
export { linuxImage, linuxPdfPreview, linuxDocumentFont } from './actions/media-linux.ts';
export { linuxTrashDir } from './actions/files-linux.ts';
export {
  dataDir,
  logsDir,
  redirectedFolder,
  userFolder,
  type UserFolderKind,
  type Where
} from './dirs.ts';
export { forgeProgram, forgeEnvironment, type ForgeTool } from './forge-tools.ts';
export { run, type RunOptions, type RunResult } from './exec.ts';
export { startSupervised, type Supervised, type SupervisedOptions } from './supervised.ts';
export { runGrouped, type GroupedOptions, type GroupedResult } from './grouped.ts';
export { powershellJson } from './powershell.ts';
export { combinePath, delimiterOf, pathDirs, pathList } from './path-list.ts';
export { envPath, findTool, npmShimScript, spawnTool, toolIn, type Tool } from './tools.ts';
export {
  isDenied,
  queryRows,
  queryText,
  realText,
  withCopy,
  type CopyResult,
  type QueryOptions,
  type QueryResult,
  type Row
} from './sqlite.ts';
export { cloudOnly, type CloudAnswer } from './cloud.ts';
export { isSandboxed } from './sandbox.ts';
export { downloadMarks, isDownload } from './downloads.ts';
export { indexedDetails, type MediaDetails } from './media.ts';
export { accountFullName } from './actions/account.ts';
export {
  chooseProjectFolder,
  filesInUse,
  lockedFiles,
  restoreFromTrash,
  trashFiles
} from './actions/files.ts';
export { frontApp, frontWindowTitle, windowsIdleMs } from './actions/front.ts';
export {
  fileIdentity,
  windowsTreeIdentity,
  windowsWorktreeAvailable,
  windowsWorktreeGit,
  type CheckoutReview,
  type Expected
} from './actions/git-windows.ts';
export { mergeText } from './actions/git-windows-merge.ts';
export { WorktreeIssue, type WorktreeProblem } from './actions/worktree-issue.ts';
export {
  checkoutName,
  checkoutSlug,
  registrationName,
  markWorktreeRoot
} from './actions/worktree-indexing.ts';
export { linuxWorktreeAvailable, linuxWorktreeCommand } from './actions/git-linux.ts';
export { linuxDefender, type LinuxDefender } from './actions/defender-linux.ts';
export {
  launchOnMac,
  installedApps,
  type InstalledApp,
  addToCalendar,
  openApp,
  openAppArgs,
  openItem,
  openBrowserFile,
  showInFolder
} from './actions/open.ts';
export { macClipboardEnv, pasteInto, type PasteResult } from './actions/paste.ts';
export { isMessageHandle, sendMessage, type SendResult } from './actions/send.ts';
export {
  deleteSecret,
  memorySecrets,
  readSecret,
  saveSecret,
  secretStore,
  useSecretStore,
  type SecretId,
  type SecretStore
} from './actions/secrets.ts';
export { speakToFile, systemVoices, type SystemVoice } from './actions/speech.ts';
export { speakWithModel, type ModelSpeech } from './actions/voice-model.ts';
export { isUnavailable, unavailable, type Unavailable } from './actions/unavailable.ts';

export {
  openProjectApp,
  desktopChoices,
  startProjectBox,
  type ProjectProcess
} from './project-apps.ts';

export { directInterface } from './actions/tailscale.ts';

export async function checkpointGit(folder: string, common: string, registration: string) {
  return (await import('./actions/checkpoint-git.ts')).checkpointGit(folder, common, registration);
}
export { openSSH, sshPath, needsGitKeyscan } from './ssh.ts';
export { tailscaleStatus } from './actions/tailscale.ts';
