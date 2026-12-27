// A local drawer, never a destination passed to the desktop app launcher.
export const builtInTerminal = 'Uuli (built-in)';
export const apps = {
  terminal: {
    Terminal: 'com.apple.Terminal',
    Warp: 'dev.warp.Warp-Stable',
    iTerm2: 'com.googlecode.iterm2',
    Ghostty: 'com.mitchellh.ghostty'
  },
  editor: {
    'VS Code': 'com.microsoft.VSCode',
    Cursor: 'com.todesktop.230313mzl4w4u92',
    Zed: 'dev.zed.Zed',
    Xcode: 'com.apple.dt.Xcode'
  }
};
export type Launcher = keyof typeof apps;
const bundles = new Map(
  Object.entries({ ...apps.terminal, ...apps.editor, Finder: 'com.apple.finder' })
);
export function appBundle(name: string) {
  return bundles.get(name);
}
export function appChoices(bundles: string[]) {
  const found = new Set(bundles);
  const available = (kind: Launcher) =>
    Object.entries(apps[kind])
      .filter(([, bundle]) => found.has(bundle))
      .map(([name]) => name);
  return { terminal: available('terminal'), editor: available('editor') };
}
export function preferredApp(kind: Launcher, saved: string | null) {
  if (saved && (Object.hasOwn(apps[kind], saved) || (kind === 'editor' && saved === 'Finder')))
    return saved;
  return kind === 'terminal' ? builtInTerminal : 'VS Code';
}
