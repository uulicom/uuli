// Whose home Uuli reads. The app and the dev server read the real home; UULI_SCAN_HOME points at
// a synthetic person's. A copy on its own UULI_HOME without a synthetic home, and any sandbox,
// reads none, so no scratch copy shows the owner's real data.
import { homedir } from 'node:os';
import { resolve, sep } from 'node:path';
import type { AccessChoice, SourceKind } from '@uuli/contract';
import { isSandboxed } from '@uuli/platform';

/** The separate Mac launcher starts Vite with its own home, never the release server. */
export function desktopDev(env: NodeJS.ProcessEnv = process.env) {
  return env.VITE_UULI_DESKTOP_DEV === 'daily' || env.VITE_UULI_DESKTOP_DEV === 'fresh';
}

// Production has its own profile and signed resources. A browser server or
// Fresh Start must never inherit access just because it is running on a Mac.
export function installedMac(
  env = process.env,
  os = process.platform,
  production = import.meta.env?.PROD
) {
  return (
    production === true &&
    os === 'darwin' &&
    env.UULI_APP === '1' &&
    !!env.UULI_RESOURCES &&
    env.VITE_UULI_DESKTOP_DEV === undefined &&
    !env.UULI_SCAN_HOME &&
    !isSandboxed(env)
  );
}

/** The packaged Linux desktop, never a development server, synthetic home or test.
 * Only opt in to features with a Linux implementation. Native Mac grants stay separate. */
export function installedLinux(
  env = process.env,
  os = process.platform,
  production = import.meta.env?.PROD
) {
  return (
    production === true &&
    os === 'linux' &&
    env.UULI_APP === '1' &&
    !!env.UULI_RESOURCES &&
    env.VITE_UULI_DESKTOP_DEV === undefined &&
    !env.UULI_SCAN_HOME &&
    !isSandboxed(env)
  );
}

export function macDesktop(env = process.env, os = process.platform) {
  return (
    installedMac(env, os) ||
    (import.meta.env?.DEV === true &&
      os === 'darwin' &&
      env.VITE_UULI_DESKTOP_DEV === 'daily' &&
      env.UULI_APP === '1' &&
      !env.UULI_SCAN_HOME &&
      !isSandboxed(env))
  );
}

export function optimizedChat() {
  return installedMac() || desktopDev();
}

export function voiceControl() {
  return installedMac() || (desktopDev() && process.platform === 'darwin');
}

/** The home folder to read, or null when this copy must read none. */
export function readHome(env: NodeJS.ProcessEnv = process.env): string | null {
  if (env.UULI_SCAN_HOME) return env.UULI_SCAN_HOME;
  if (isSandboxed(env)) return null;
  const scratch = !!env.UULI_HOME && env.UULI_APP !== '1';
  return scratch ? null : homedir();
}

/**
 * A copy on its own data folder that is not the app: a scratch or persona copy. It never sends a
 * message or pastes into another app, since the person it shows is not this Mac's.
 */
export const isScratchCopy = (env: NodeJS.ProcessEnv = process.env): boolean =>
  !!env.UULI_HOME && env.UULI_APP !== '1';

/**
 * A scratch copy outside a sandbox: a running copy that shows an invented person. Its AI calls run
 * on the developer's own login, and its home is plain files. A sandbox is left out: its tests stand
 * in for the AI and the home.
 */
export const isLiveScratchCopy = (env: NodeJS.ProcessEnv = process.env): boolean =>
  isScratchCopy(env) && !isSandboxed(env);

/** The sources that live in a home folder: all a scratch copy reads, and only in its own home. */
export const HOME_SOURCES: readonly SourceKind[] = [
  'git',
  'agents',
  'browser',
  'files',
  'messages',
  'calendar'
];

/**
 * What a scratch copy may read of `choice`: the home sources, and only folders inside `home`, so
 * no switch or picked folder reaches this Mac's apps, system or the owner's own files.
 */
export function homeOnly(choice: AccessChoice, home: string | null): AccessChoice {
  const root = home ? resolve(home) : null;
  const inside = (f: string) =>
    !!root && (f.startsWith('~/') || resolve(f) === root || resolve(f).startsWith(root + sep));
  return {
    ...choice,
    sources: Object.fromEntries(
      Object.entries(choice.sources).filter(([k]) => HOME_SOURCES.includes(k as SourceKind))
    ),
    folders: choice.folders.filter(inside)
  };
}

/** A path under no real home, for readers that need a string: nothing is ever found there. */
export const NO_HOME = '/var/empty/uuli-no-home';
