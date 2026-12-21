import type { RawItem } from '@uuli/contract';
import type { memory } from '@uuli/memory';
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
  visible: Pick<RawItem, 'source' | 'kind' | 'label'>[],
  totals: { app: string; ms: number }[]
): Defaults {
  const installed = new Set(
    visible
      .filter((item) => item.source === 'apps' && item.kind === 'app')
      .map((item) => destination(item.label))
  );
  const time = new Map<string, number>();
  for (const { app, ms } of totals) {
    const name = destination(app);
    if (ms > 0 && Number.isFinite(ms) && installed.has(name))
      time.set(name, (time.get(name) ?? 0) + ms);
  }
  const result: Defaults = {};
  for (const kind of ['terminal', 'editor'] as const) {
    const candidates = Object.keys(apps[kind]).filter((name) => installed.has(name));
    // Within a category every percentage has the same denominator. Compare
    // milliseconds directly, without rounding. Catalog order breaks exact ties.
    candidates.sort((a, b) => (time.get(b) ?? 0) - (time.get(a) ?? 0));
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
