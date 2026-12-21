import type { RawItem } from '@uuli/contract';
import type { memory } from '@uuli/memory';
import type { AppSpan } from './apptime/history.ts';
import { apps, type Launcher } from '../chats/worktree-apps.ts';

type Store = Awaited<ReturnType<typeof memory>>;
type Defaults = Partial<Record<Launcher, string>>;
const key = 'onboarding-developer-apps';

// The Apps scan and Screen Time use .app filenames. Only ever launch a known
// destination from the same list as Settings, never a string from a scan.
function destination(label: string) {
  switch (label) {
    case 'Visual Studio Code':
    case 'Code':
    case 'VSCode':
      return 'VS Code';
    case 'iTerm':
      return 'iTerm2';
    default:
      return label;
  }
}

/** Use only the reveal's permitted apps and its already gated 30 days of foreground time. */
export function onboardingApps(
  visible: Pick<RawItem, 'source' | 'kind' | 'label' | 'at'>[],
  spans: readonly AppSpan[],
  now: Date
): Defaults {
  const usage = new Map<
    string,
    { month: number; last15: number; opened: number; focused: number }
  >();
  for (const item of visible) {
    if (item.source !== 'apps' || item.kind !== 'app') continue;
    const name = destination(item.label);
    if (!Object.hasOwn(apps.editor, name) && !Object.hasOwn(apps.terminal, name)) continue;
    const opened = item.at ? Date.parse(item.at) : 0;
    usage.set(name, {
      month: 0,
      last15: 0,
      opened: opened <= now.getTime() ? opened : 0,
      focused: 0
    });
  }
  const half = now.getTime() - 15 * 86_400_000;
  for (const { app, start, end } of spans) {
    const row = usage.get(destination(app));
    if (!row) continue;
    row.month += end - start;
    row.last15 += Math.max(0, end - Math.max(start, half));
    row.focused = Math.max(row.focused, start);
  }
  const result: Defaults = {};
  for (const kind of ['terminal', 'editor'] as const) {
    const candidates = Object.keys(apps[kind]).filter((name) => usage.has(name));
    // The denominator of each share is common to the category. Compare exact
    // durations so even a fraction of a percentage point wins before recency.
    candidates.sort((a, b) => {
      const x = usage.get(a)!;
      const y = usage.get(b)!;
      return (
        y.month - x.month || y.last15 - x.last15 || y.opened - x.opened || y.focused - x.focused
      );
    });
    if (candidates.length) result[kind] = candidates[0];
  }
  return result;
}

export async function saveOnboardingApps(mem: Store, choices: Defaults) {
  // An interrupted first scan can run twice. Never replace its original choice.
  await mem.db.query(
    'insert into settings (key, value) values ($1, $2::jsonb) on conflict (key) do nothing',
    [key, JSON.stringify(choices)]
  );
}

export async function onboardingDefaults(mem: Store) {
  return (await mem.getSetting<Defaults>(key)) ?? {};
}
