// What works on this computer, read once from /api/platform when the app loads (the root
// layout's load). Every control that depends on the system asks here by feature id: when the
// feature is off, the control stays in view, disabled, with the reason beside it.
import { setVoicePlatform } from './voice/inputs.ts';
import type { Capabilities, FeatureId, Os } from '@uuli/platform';
import { asMac, reasonOff, shortcutFor, wordsFor, type Shortcut, type Words } from './platform.ts';

type Desktop = Capabilities & {
  macDesktop: boolean;
  worktreeDesktop?: boolean;
  projectCommands?: boolean;
  voiceControl: boolean;
  interactiveSignIn: boolean;
  sample?: boolean;
  linuxDesktop: boolean;
  audioOutput?: boolean;
};
let table = $state<Desktop | null>(null);
let loading: Promise<void> | null = null;

async function read(fetcher: typeof fetch): Promise<void> {
  try {
    const r = await fetcher('/api/platform');
    if (!r.ok) throw new Error(`/api/platform: ${r.status}`);
    const got = (await r.json()) as Desktop;
    setVoicePlatform(got.os);
    // Development only: `?machine=Mac` shows the Mac's view on any system, for screenshots.
    const mac = import.meta.env.DEV && new URL(location.href).searchParams.get('machine') === 'Mac';
    table = mac ? { ...got, ...asMac(got) } : got;
  } catch (e) {
    // Without the table every control is offered and named as on the Mac, as before the table
    // existed; a feature that does not work still answers its reason from the server.
    console.error('Could not read what works on this computer', e);
  }
}

export const platform = {
  get phoneDesktop() {
    return table?.macDesktop === true || table?.worktreeDesktop === true;
  },
  get worktreeHandoffs() {
    return table?.os === 'win32' || table?.os === 'linux'
      ? table.worktreeDesktop === true && !reasonOff(table, 'git-worktrees')
      : !reasonOff(table, 'live-commands');
  },
  get teamProjectIssue(): string | undefined {
    return (
      this.why('team-git') ??
      (this.worktreeHandoffs
        ? undefined
        : 'Team projects need isolated Git worktrees on this computer.')
    );
  },
  get projectDesktop() {
    return table?.macDesktop === true || table?.worktreeDesktop === true;
  },
  get projectCommands() {
    return table?.os === 'darwin'
      ? !reasonOff(table, 'live-commands')
      : table?.projectCommands === true;
  },
  get macDesktop() {
    return table?.macDesktop === true;
  },
  get linuxDesktop() {
    return table?.linuxDesktop === true;
  },
  get sample() {
    return table?.sample === true;
  },
  get interactiveSignIn() {
    return table?.interactiveSignIn === true;
  },
  get voiceControl() {
    return table?.voiceControl === true;
  },
  get audioIssue() {
    if (table?.audioOutput === false)
      return 'Sound is unavailable. Start your desktop audio service and reopen Uuli to listen.';
    return undefined;
  },
  /** Reads the table, once per app load; later calls wait on the first. */
  load(fetcher: typeof fetch = fetch): Promise<void> {
    loading ??= read(fetcher);
    return loading;
  },
  /** True when feature `id` works here. */
  can(id: FeatureId): boolean {
    return !reasonOff(table, id);
  },
  /** Why feature `id` does not work here ("Not available on Windows yet"), or undefined. */
  why(id: FeatureId): string | undefined {
    return reasonOff(table, id);
  },
  /** The feature's short name, as the table gives it: "Showing a file in its folder". */
  label(id: FeatureId): string | undefined {
    return table?.features[id].label;
  },
  /** The system the app runs on; the Mac's until the table is read, as before it existed. */
  get os(): Os {
    return table?.os ?? 'darwin';
  },
  /** The computer's own words: "this {computer}", "Show in {fileManager}". */
  get words(): Words {
    return wordsFor(table?.machine ?? 'Mac');
  },
  /** How a shortcut is written and held here: "⌘K" on the Mac, "Ctrl+K" elsewhere. */
  get shortcut(): Shortcut {
    return shortcutFor(this.os);
  }
};
