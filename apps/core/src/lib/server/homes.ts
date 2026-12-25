// Whose home Uuli reads. The app and the dev server read the real home; UULI_SCAN_HOME points at
// a synthetic person's. A copy on its own UULI_HOME without a synthetic home, and any sandbox,
// reads none, so no scratch copy shows the owner's real data.
import { homedir } from 'node:os';
import { resolve, sep } from 'node:path';
import type { AccessChoice, SourceKind } from '@uuli/contract';
import { isSandboxed } from '@uuli/platform';

/** Only the disposable Windows sample may identify itself as such in the UI. */
export function windowsSample(env = process.env, os = process.platform) {
  return (
    os === 'win32' &&
    env.UULI_WINDOWS_SAMPLE === '1' &&
    env.UULI_NO_WATCH === '1' &&
    env.UULI_SANDBOX === '1' &&
    !!env.UULI_HOME &&
    !!env.UULI_SCAN_HOME
  );
}

/** The separate Mac launcher starts Vite with its own home, never the release server. */
export function desktopDev(env: NodeJS.ProcessEnv = process.env) {
  return env.VITE_UULI_DESKTOP_DEV === 'daily' || env.VITE_UULI_DESKTOP_DEV === 'fresh';
}

// Production has its own profile and signed resources. A browser server or
// Fresh Start must never inherit access just because it is running on a Mac.
function installedApp(env: NodeJS.ProcessEnv, production: boolean | undefined) {
  return (
    production === true &&
    env.UULI_APP === '1' &&
    !!env.UULI_RESOURCES &&
    env.VITE_UULI_DESKTOP_DEV === undefined &&
    !env.UULI_SCAN_HOME &&
    !isSandboxed(env)
  );
}

export function installedMac(
  env = process.env,
  os = process.platform,
  production = import.meta.env?.PROD
) {
  return os === 'darwin' && installedApp(env, production);
}

/** The installed Windows app can manage remote accounts. Never grant Mac privileges here. */
export function installedWindows(
  env = process.env,
  os = process.platform,
  production = import.meta.env?.PROD
) {
  return os === 'win32' && installedApp(env, production);
}

export function installedLinux(
  env = process.env,
  os = process.platform,
  production = import.meta.env?.PROD
) {
  return os === 'linux' && installedApp(env, production);
}

// A daily desktop build can use the same local worktree and sign-in UI.
// A sample, browser-only server or Fresh Start cannot inherit desktop access.
function realDesktop(env: NodeJS.ProcessEnv, production?: boolean, development?: boolean) {
  return (
    installedApp(env, production) ||
    (development === true &&
      !production &&
      env.VITE_UULI_DESKTOP_DEV === 'daily' &&
      env.UULI_APP === '1' &&
      !!env.UULI_RESOURCES &&
      !!env.UULI_HOME &&
      !env.UULI_SCAN_HOME &&
      !isSandboxed(env))
  );
}

export function interactiveSignIn(
  env = process.env,
  os = process.platform,
  production = import.meta.env?.PROD,
  development = import.meta.env?.DEV
) {
  return (
    os === 'darwin' ||
    ((os === 'win32' || os === 'linux') && realDesktop(env, production, development))
  );
}

// Account operations use the same desktop boundary as interactive sign-in on the guests.
// Keep this independent of worktree and native command permissions.
export function accountDesktop(
  env = process.env,
  os = process.platform,
  production = import.meta.env?.PROD,
  development = import.meta.env?.DEV
) {
  return (os === 'win32' || os === 'linux') && realDesktop(env, production, development);
}

// Worktree support does not grant shell access or extend to sample profiles.
export function worktreeDesktop(
  env = process.env,
  os = process.platform,
  production = import.meta.env?.PROD,
  development = import.meta.env?.DEV
) {
  return (os === 'win32' || os === 'linux') && realDesktop(env, production, development);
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

// Prompt compaction and scoped thread reuse grant no native tool privileges.
export function optimizedChat(
  env = process.env,
  os = process.platform,
  production = import.meta.env?.PROD
) {
  return (
    desktopDev(env) ||
    installedMac(env, os, production) ||
    installedWindows(env, os, production) ||
    installedLinux(env, os, production)
  );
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
  !!env.UULI_HOME && (env.UULI_APP !== '1' || windowsSample(env));

/**
 * A scratch copy outside a sandbox: a running copy that shows an invented person. Its AI calls run
 * on the developer's own login, and its home is plain files. A sandbox is left out: its tests stand
 * in for the AI and the home.
 */
export const isLiveScratchCopy = (env: NodeJS.ProcessEnv = process.env): boolean =>
  isScratchCopy(env) && !isSandboxed(env);

/** A test, eval or scratch server has no permission to inspect this computer or its drives. */
export const limitedToHome = (env: NodeJS.ProcessEnv = process.env): boolean =>
  isScratchCopy(env) || isSandboxed(env) || !!env.UULI_SCAN_HOME;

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
  const inside = (f: string) => {
    if (!root) return false;
    const path = f.startsWith('~/') ? resolve(root, f.slice(2)) : resolve(f);
    return path === root || path.startsWith(root + sep);
  };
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
