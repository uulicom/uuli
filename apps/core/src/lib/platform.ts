// The parts of "what works on this computer" that need no Svelte: the computer's own words for
// the things Uuli names, its shortcuts, and the Mac's table for development. The store that
// holds the table is `platform.svelte.ts`; these live apart so the tests can run them with plain
// Node, and so the server can say the same words (`server/words.ts`).
import type { Capabilities, FeatureId, Machine, Os } from '@uuli/platform';

/** The computer's own name for each thing Uuli mentions in a sentence. */
export interface Words {
  /** The name in sentences such as “on this computer”. */
  computer: 'Mac' | 'computer';
  /** The system's name: "Finder or macOS said no". */
  system: string;
  /** Where a file is shown: "Show in Finder". */
  fileManager: string;
  /** Where a deleted file waits: "Move to Trash", "the Recycle Bin". */
  trash: string;
  /** The system's settings app: "Open System Settings". */
  settingsApp: string;
  /** Where the system keeps a secret: "in your Keychain". */
  keychain: string;
  /** Where a file can live without being on this computer: "only in iCloud", "the cloud". */
  cloud: string;
  /** The everyday folder for videos: the Mac's Movies, Videos elsewhere. */
  videos: string;
  /**
   * The messages switch: its name (the switch's label), its name inside a sentence ("Uuli isn't
   * reading chat app alerts"), its name as a verb (Settings), and what it reads here. On Windows it
   * reads chat app alerts alone, so it never names Messages or WhatsApp there.
   */
  chats: { name: string; named: string; read: string; reads: string };
}

const MAC_CHATS = {
  name: 'Messages and chats',
  named: 'Messages and chats',
  read: 'Read Messages and chats',
  reads: 'Messages, WhatsApp, and alerts from Slack, Teams and Signal'
};

// One row per word for the computer, so a new machine fails the type check until it has words.
const WORDS: Record<Machine, Words> = {
  Mac: {
    computer: 'Mac',
    system: 'macOS',
    fileManager: 'Finder',
    trash: 'Trash',
    settingsApp: 'System Settings',
    keychain: 'Keychain',
    cloud: 'iCloud',
    videos: 'Movies',
    chats: MAC_CHATS
  },
  PC: {
    computer: 'computer',
    system: 'Windows',
    fileManager: 'File Explorer',
    trash: 'Recycle Bin',
    settingsApp: 'Settings',
    keychain: 'Credential Manager',
    cloud: 'the cloud',
    videos: 'Videos',
    chats: {
      name: 'Chat app alerts',
      named: 'chat app alerts',
      read: 'Read chat app alerts',
      reads: 'Alerts from chat apps such as Slack, Teams and Discord'
    }
  },
  computer: {
    computer: 'computer',
    system: 'Linux',
    fileManager: 'your file manager',
    trash: 'Trash',
    settingsApp: 'Settings',
    keychain: 'keyring',
    cloud: 'the cloud',
    videos: 'Videos',
    // No desktop notification history reader on Linux.
    chats: {
      name: 'Chat messages',
      named: 'chat messages',
      read: 'Read chat messages',
      reads: 'Messages and notification previews from chat apps'
    }
  }
};

export function wordsFor(machine: Machine): Words {
  return WORDS[machine];
}

/** The modifier keys of a key press, as a `KeyboardEvent` has them. */
export type Modifiers = Pick<KeyboardEvent, 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>;

/** A shortcut as the system writes and holds it: Command on the Mac, Ctrl everywhere else. */
export interface Shortcut {
  /** What the screen shows: "⌘K" on the Mac, "Ctrl+K" elsewhere. */
  label(key: string): string;
  /** The `aria-keyshortcuts` value: "Meta+K", "Control+K". */
  aria(key: string): string;
  /** True when the press holds the shortcut's modifier and no other. */
  held(e: Modifiers): boolean;
}

export function shortcutFor(os: Os): Shortcut {
  const mac = os === 'darwin';
  const [key, other] = mac ? (['metaKey', 'ctrlKey'] as const) : (['ctrlKey', 'metaKey'] as const);
  return {
    label: (k) => (mac ? `⌘${k}` : `Ctrl+${k}`),
    aria: (k) => `${mac ? 'Meta' : 'Control'}+${k}`,
    held: (e) => e[key] && !e[other] && !e.altKey && !e.shiftKey
  };
}

/** The reason to show beside a feature that does not work here, or undefined when it does. */
export function reasonOff(table: Capabilities | null, id: FeatureId): string | undefined {
  const f = table?.features[id];
  return f && !f.available ? f.reason : undefined;
}

/**
 * The Mac's table, built from any system's: every feature works on the Mac (each row in
 * `@uuli/platform`'s capabilities lists it), so each is available with its own label.
 * Development only, so the Mac's view can be seen and screenshotted on another system.
 */
export function asMac(table: Capabilities): Capabilities {
  const features = { ...table.features };
  for (const id of Object.keys(features) as FeatureId[])
    features[id] =
      id === 'system-voice'
        ? { available: false, reason: 'Not available on macOS yet', label: features[id].label }
        : { available: true, label: features[id].label };
  return { os: 'darwin', machine: 'Mac', features };
}
