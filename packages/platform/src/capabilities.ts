// What Uuli can do on each operating system, in one table. Code checks a
// feature here before it reads or changes anything, and the app shows the
// reason when a feature is off. Adding Windows support to a feature means
// adding 'win32' to its row here, in the same change as the code.
import type { SourceKind } from '@uuli/contract';
import { machineOf, os as current, osName, type Machine, type Os } from './os.ts';

interface Feature {
  /** A short name the app can show: "Your code", "Spoken replies". */
  label: string;
  /** The systems the feature works on today. */
  on: readonly Os[];
}

const MAC: readonly Os[] = ['darwin'];
// Readers that ask Windows' own stores (the registry, PowerShell) and actions built on Windows'
// own APIs, with no Linux version yet.
const MAC_AND_WINDOWS: readonly Os[] = ['darwin', 'win32'];
const EVERYWHERE: readonly Os[] = ['darwin', 'win32', 'linux'];

// Each scanner, by the source kind it reads. The type checker asks for a row for every kind.
const SCANNERS: Record<SourceKind, Feature> = {
  apps: { label: 'Apps you use', on: EVERYWHERE },
  system: { label: 'This computer', on: EVERYWHERE },
  tools: { label: 'Tools and games', on: EVERYWHERE },
  git: { label: 'Your code', on: EVERYWHERE },
  agents: { label: 'AI agents', on: EVERYWHERE },
  browser: { label: 'Sites you visit', on: EVERYWHERE },
  files: { label: 'Your files', on: EVERYWHERE },
  screenshots: { label: 'Screenshots', on: EVERYWHERE },
  music: { label: 'Music and podcasts', on: MAC },
  // On Windows the switch reads chat app alerts only: each reader below keeps its own row.
  messages: { label: 'Messages', on: MAC_AND_WINDOWS },
  calendar: { label: 'Calendar', on: MAC },
  mail: { label: 'Mail', on: MAC }
};

// Everything else that depends on the system. A name a scanner already uses is a type error
// here, so one id always means one thing.
const NAMED = {
  // Reading, beyond the scanners.
  imessage: { label: 'Messages app', on: MAC },
  whatsapp: { label: 'WhatsApp', on: MAC },
  alerts: { label: 'Chat app alerts', on: MAC_AND_WINDOWS },
  contacts: { label: 'Contacts', on: MAC },
  'screen-time': { label: 'Screen Time', on: MAC },
  'full-disk-access': { label: 'Full Disk Access', on: MAC },
  'setup-permissions': { label: 'Asking for permissions', on: MAC },
  // Document text, one row per kind the documents reader names.
  'document-pdf': { label: 'Text of PDFs', on: EVERYWHERE },
  'document-markdown': { label: 'Text of Markdown files', on: EVERYWHERE },
  'document-text': { label: 'Text of plain-text files', on: EVERYWHERE },
  'document-word': { label: 'Text of Word documents', on: EVERYWHERE },
  'document-rtf': { label: 'Text of RTF documents', on: EVERYWHERE },
  'document-opendocument': { label: 'Text of OpenDocument files', on: EVERYWHERE },
  'document-sheet': { label: 'Text of Excel workbooks (.xlsx)', on: EVERYWHERE },
  // Mac uses Vision. Windows and Linux ship offline English recognition.
  'scan-text': { label: 'Text in scans and photos of documents', on: EVERYWHERE },
  // Spotlight on the Mac; on Windows the Mark of the Web (`downloads.ts`) and the Windows Search
  // index (`media.ts`). Linux keeps neither.
  'file-details': { label: 'Photo, video and download details', on: MAC_AND_WINDOWS },
  // The voice study reads a document only when it can tell the user wrote it, not downloaded it:
  // the Mac's download attributes, Windows' Mark of the Web. Linux records neither, so there it
  // leaves documents out rather than guess.
  'voice-study-documents': {
    label: 'Learning how you write from your documents',
    on: MAC_AND_WINDOWS
  },
  // Noting the day as it happens.
  'watch-front-app': { label: 'Noting the app in front', on: EVERYWHERE },
  // On the Mac titles need the user's Accessibility grant. Windows has no such step, so there
  // the person's own "Note window titles" switch is the yes, off until they turn it on, and
  // `actions/front.ts` reads nothing without it.
  'watch-window-titles': { label: 'Noting window titles', on: EVERYWHERE },
  'watch-pages': { label: 'Noting pages you visit', on: EVERYWHERE },
  'watch-files': { label: 'Noting files you change', on: EVERYWHERE },
  // The floating panel.
  'panel-capture': { label: 'Seeing what you selected in another app', on: MAC_AND_WINDOWS },
  'panel-paste': { label: 'Putting a draft into another app', on: MAC_AND_WINDOWS },
  // Sending a message the user approved.
  'send-message': { label: 'Sending a message you approved in Messages', on: MAC },
  // Pages and actions.
  people: { label: 'People', on: MAC },
  // From the app on the Mac; on Windows only the site icon a browser saved (apps/core agent-icon.ts).
  'agent-icon': { label: "Your AI's icon, from this computer", on: EVERYWHERE },
  // Read-only checks on Linux. Only the Mac has a firewall action.
  defender: { label: 'Defender', on: ['darwin', 'linux'] },
  'system-voice': { label: 'Spoken replies in the system voice', on: ['win32'] },
  // Kyutai's Pocket TTS program, bundled for each system it is built for (2026-12-04).
  'uuli-voice': { label: "Uuli's own voice, made on this computer", on: EVERYWHERE },
  secrets: { label: 'Keeping your key in the system keychain', on: EVERYWHERE },
  'organize-trash': { label: 'Moving files to the Trash', on: EVERYWHERE },
  'organize-in-use': { label: 'Checking a file is not open or locked', on: EVERYWHERE },
  'account-name': { label: "Your name from this computer's account", on: EVERYWHERE },
  'phone-direct': { label: 'Direct phone connections', on: EVERYWHERE },
  'choose-folder': { label: 'Choosing a project folder', on: EVERYWHERE },
  'show-in-folder': { label: 'Showing a file in its folder', on: EVERYWHERE },
  'open-item': { label: 'Opening a file or link', on: EVERYWHERE },
  'open-app': { label: 'Opening the app a message came from', on: MAC },
  'add-to-calendar': { label: 'Adding a date to your calendar', on: EVERYWHERE },
  // A work session's checks and commands run boxed by macOS's sandbox-exec (2026-12-07); with no
  // box elsewhere, they never run there. Changing files works everywhere.
  'git-worktrees': { label: 'Isolated Git worktrees', on: EVERYWHERE },
  // Local checkout support alone does not authorize worker commits or merges.
  'team-git': { label: 'Team project changes', on: ['darwin', 'linux'] },
  'live-commands': { label: "Running a repo's checks and commands in a box", on: MAC },
  // A chat's Word, RTF and ODT documents are made by macOS's textutil (2026-12-07); a PDF or a web
  // page is made in Uuli itself, everywhere.
  'word-documents': { label: 'Making Word, RTF and ODT documents', on: EVERYWHERE },
  // A chat's image changes (convert, resize, crop) are made by macOS's sips (2026-12-07).
  'image-convert': { label: 'Converting, resizing and cropping images', on: EVERYWHERE },
  // Uuli's own Postgres beside the app (2026-12-04): built for Apple silicon Macs only so far;
  // elsewhere memory stays in PGlite.
  'postgres-native': { label: 'Your memory in its own Postgres', on: MAC }
} satisfies Record<string, Feature> & Partial<Record<SourceKind, never>>;

/** A feature's id: a scanner's source kind, or one of the named features above. */
export type FeatureId = SourceKind | keyof typeof NAMED;

const FEATURES: Record<FeatureId, Feature> = { ...SCANNERS, ...NAMED };

// The keys of FEATURES are exactly FeatureId: it is built from the two tables that define it.
export const FEATURE_IDS = Object.keys(FEATURES) as readonly FeatureId[];

/** One feature on one system, as the app shows it. */
export type Capability =
  { available: true; label: string } | { available: false; reason: string; label: string };

export interface Capabilities {
  os: Os;
  machine: Machine;
  features: Record<FeatureId, Capability>;
}

/** True when feature `id` works on `os` today. */
export function available(id: FeatureId, os: Os = current): boolean {
  return FEATURES[id].on.includes(os);
}

/** Every feature on `os`, each with its label and, when it is off, the reason to show. */
export function capabilities(os: Os = current): Capabilities {
  const reason = `Not available on ${osName(os)} yet`;
  // Empty for one moment: the loop below gives it a row for every id.
  const features = {} as Record<FeatureId, Capability>;
  for (const id of FEATURE_IDS) {
    const { label } = FEATURES[id];
    features[id] = available(id, os)
      ? { available: true, label }
      : { available: false, reason, label };
  }
  return { os, machine: machineOf(os), features };
}
