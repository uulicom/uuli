// @uuli/funnel: reads metadata on this Mac into RawItems, decides what the
// guardrails keep, and tracks what changed between scans.
import type { SourceKind } from '@uuli/contract';
import { SOURCE_KINDS } from '@uuli/contract';
import { available, os } from '@uuli/platform';
import { SCANNERS } from './scanners/index.ts';

export { SCANNERS };
export { runScan, SCANNER_TIMEOUT_MS, type ScanOptions } from './scan.ts';
export { runScanOffThread } from './scan-thread.ts';
export {
  detectAgents,
  parseVersion,
  emailFromStatus,
  codexMethod,
  agyAccount,
  defaultProfileDir,
  profileLabelFor
} from './agents-detect.ts';
export {
  BUILTIN_GUARDRAILS,
  BUILTIN_ON_BY_DEFAULT,
  onByDefault,
  credentialName,
  decide,
  decideText,
  isCredentialFile,
  significantWords
} from './guard.ts';
export { rulesFor, switchedOn, type GuardPurpose } from './rules.ts';
export { STOP_WORDS } from './tokens.ts';
export { itemId, fingerprint, diff, type ItemDiff } from './fingerprint.ts';
// A chat's live reads (apps/core/src/lib/server/live/): the same names, kinds and git setup.
export { AI_FILES, aiWritten, inTitlesOnly } from './util/never-read.ts';
export { extractText, imageText, readableImage, readableKind } from './scanners/documents.ts';
export { readScan, scanHelper, SCAN_MS, SCAN_PAGES } from './scanners/scan-text.ts';
export { gitEnv } from './util/git-commits.ts';
export {
  findIn,
  folderOf,
  listTranscripts,
  placeOf,
  placeText,
  readBackward,
  readForward,
  SESSION_APPS,
  type Entry,
  type SessionApp,
  type SessionProfile,
  type Transcript
} from './sessions/transcripts.ts';
export {
  tokensFromName,
  tokensFromPath,
  registrableDomain,
  registrableName,
  hostOf
} from './tokens.ts';
export { ScanSkipped, type ScanContext, type Scanner } from './types.ts';
export {
  ALERT_APPS,
  attributedText,
  handleKey,
  identityKey,
  loadContacts,
  readAlerts,
  readContacts,
  readDown,
  readIMessage,
  readWhatsApp,
  BATCH_ROWS,
  type Contact,
  type ContactsRead,
  type HeldRow,
  type ReadDown,
  windowsAlertCursor,
  WINDOWS_NOTIFICATIONS_DB,
  type Msg,
  type ReadOptions,
  type ReadResult
} from './messages/read.ts';
export { IMESSAGE_DB, NOTIFICATIONS_DB, WHATSAPP_DB } from './messages/read.ts';
export {
  boxOf,
  emlxTail,
  ENVELOPE_INDEX,
  isSent,
  MAIL_DIR,
  MAIL_TEXT_MAX,
  mailRoot,
  neverRead,
  newestMailRow,
  readMail
} from './mail/read.ts';
export {
  decodeWords,
  emlxMessage,
  htmlToText,
  isBulk,
  parseMail,
  trimQuoted,
  type ParsedMail
} from './mail/mime.ts';
export { readAllMessages, partOfDay } from './scanners/messages.ts';
export { withCopy, queryJson, APPLE_EPOCH_OFFSET } from './util/sqlite.ts';
export {
  BROWSERS,
  chromiumRoots,
  chromiumProfiles,
  firefoxHistories,
  firefoxVisitSql,
  countedSql,
  DEEP_DAYS,
  historyRow,
  isBrowserBundle,
  type HistoryRow
} from './scanners/browser.ts';
// Page addresses and a page's text, for a chat's read_page (docs/decisions/2026-12-07_uuli-keeps-page-addresses-and-reads-pages-on-ask.md).
export { ADDRESS_CHARS, decodeEntities, pageAddress, pageText, type PageText } from './web.ts';
export { run as runFile } from './util/exec.ts';
export {
  allDaySpan,
  CALENDAR_DB,
  eventDay,
  readCalendar,
  type CalEvent,
  type CalendarResult
} from './calendar/read.ts';

export interface SourceDescription {
  kind: SourceKind;
  label: string;
  reads: string;
  /** True when macOS may ask the user for permission: picked folders, and Safari. */
  needsPrompt: boolean;
}

/** What each source reads, for the access screen, in SOURCE_KINDS order. */
export function describeSources(): SourceDescription[] {
  return SOURCE_KINDS.map((kind) => ({
    kind,
    label: SCANNERS[kind].label,
    reads:
      os === 'linux' && !available(kind) ? 'Not available on Linux yet.' : SCANNERS[kind].reads,
    needsPrompt: kind === 'files' || kind === 'browser'
  }));
}
export {
  aiWrittenCommit,
  captionText,
  commitText,
  filePrefix,
  ownCommits,
  ownFiles,
  passages,
  readOwnFile,
  scrub,
  spokenPassages,
  YEAR_AGO,
  type OwnFile,
  type OwnSource,
  type OwnWords
} from './writing/read.ts';
export { readPrompts, readTurns, TURN_SEP } from './scanners/prompts.ts';
// Whole AI sessions, the prompt history and the user's own AI notes, with "Learn from my AI sessions" on.
export {
  readSessions,
  readClaudeSession,
  readCodexSession,
  ownAiNotes,
  ownText,
  notePassages,
  readPromptHistory,
  type HistoryThread,
  type HistoryStats,
  type Session,
  type SessionMoment,
  type SessionTotals,
  type AiNote
} from './sessions/index.ts';
export * from './scanners/biome.ts';
export * from './scanners/agents.ts';
export { appNamesByBundle } from './scanners/apps.ts';
export { nameFromBundleId } from './scanners/knowledge.ts';
