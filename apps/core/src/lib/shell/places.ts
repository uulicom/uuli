import type { KeeperView } from '#lib/keepers/types.ts';
import type { IconName } from '#lib/ui/Icon.svelte';

/**
 * Where everything is. Two groups, in the order a day uses them: what needs you (Home, Your
 * list, Your day, What matters), then what Uuli knows and looks after (Organize, People, Memory, Defender).
 * `words` are other things a person might type to find the place.
 */
export interface Place {
  href: string;
  label: string;
  icon: IconName;
  group: 'you' | 'mac' | 'app';
  words: string[];
  help: string;
}

export const PLACES: Place[] = [
  {
    href: '/home',
    label: 'Home',
    help: 'see what needs you today',
    icon: 'home',
    group: 'you',
    words: ['today', 'dashboard']
  },
  {
    href: '/artifacts',
    label: 'My Artifacts',
    help: 'open saved pages and interactive checklists',
    icon: 'layers',
    group: 'you',
    words: ['pages', 'saved', 'checklists']
  },
  {
    href: '/list',
    label: 'Tasks',
    help: 'manage commitments and dates',
    icon: 'list',
    group: 'you',
    words: ['list', 'requests', 'archive', 'asks', 'promises', 'to do', 'todo', 'dates', 'waiting']
  },
  {
    href: '/agents',
    label: 'Agents',
    help: 'manage agents, workflows and live runs',
    icon: 'layers',
    group: 'you',
    words: ['pipeline', 'workflows', 'handoff', 'workers']
  },
  {
    href: '/agents?tab=connections',
    label: 'Connections',
    group: 'you',
    icon: 'plug',
    help: 'Connect apps and tools',
    words: [
      'mcp',
      'connectors',
      'integrations',
      'tools',
      'apps',
      'linear',
      'gmail',
      'notion',
      'github',
      'neon',
      'cloudflare'
    ]
  },
  {
    href: '/today',
    label: 'Your day',
    help: 'review activity by time',
    icon: 'day',
    group: 'you',
    words: ['timeline', 'replay', 'hours', 'history']
  },
  {
    href: '/matters',
    label: 'What matters',
    help: 'review priorities and what you told Uuli',
    icon: 'heart',
    group: 'you',
    words: ['care', 'cares', 'priorities', 'values', 'important', 'questions', 'what uuli thinks']
  },
  {
    href: '/organize',
    label: 'Organize',
    help: 'review a cleanup plan for Downloads and other folders',
    icon: 'organize',
    group: 'mac',
    words: ['files', 'downloads', 'desktop', 'tidy', 'clean up']
  },
  {
    href: '/people',
    label: 'People',
    help: 'review relationships',
    icon: 'people',
    group: 'mac',
    words: ['photos', 'family']
  },
  {
    href: '/buckets',
    label: 'Your buckets',
    help: 'group the parts of your life',
    icon: 'layers',
    group: 'mac',
    words: [
      'parts of my life',
      'work',
      'home',
      'calendar',
      'address',
      'company',
      'brand',
      'ontology'
    ]
  },
  {
    href: '/memory',
    label: 'Memory',
    help: 'explore sources, Keep private or Forget an item',
    icon: 'memory',
    group: 'mac',
    words: ['map', 'buckets', 'what uuli knows']
  },
  {
    href: '/mirror',
    label: 'The Mirror',
    help: 'revisit what Uuli learned about you',
    icon: 'eye',
    group: 'mac',
    words: ['mirror', 'reflect', 'who am i', 'look again']
  },
  {
    href: '/defender',
    label: 'Defender',
    help: 'check suspicious messages',
    icon: 'shield',
    group: 'mac',
    words: ['security', 'safe', 'scam', 'protection']
  },
  {
    href: '/usage',
    label: 'Usage',
    help: 'see the tokens your AI uses and what each plan has left',
    icon: 'usage',
    group: 'app',
    words: [
      'token usage',
      'tokens',
      'limits',
      'remaining',
      'plan limits',
      'quota',
      'consumption',
      'spend',
      'activity',
      'models',
      'ai'
    ]
  },
  {
    href: '/settings',
    label: 'Settings',
    help: 'choose access and preferences',
    icon: 'settings',
    group: 'app',
    words: ['voice', 'rules', 'guardrails', 'privacy', 'connect', 'ai']
  }
];

/** Surfaces offered both in navigation and in the AI's directions. */
export function placesFor(system: string): Place[] {
  return system === 'macOS' ? PLACES : PLACES.filter((place) => place.href !== '/people');
}

export const railPlaces = PLACES.filter((p) =>
  ['/home', '/list', '/agents', '/agents?tab=connections', '/defender'].includes(p.href)
);

export interface Notice {
  count: number;
  label: string;
}

export type Notices = Partial<Record<string, Notice>>;

/** Only live notifications. The sidebar never runs a scan to count them. */
export function placeNotices(waiting: number, open: readonly Pick<KeeperView, 'kind'>[]): Notices {
  const scams = open.filter((item) => item.kind === 'scam').length;
  const notices: Notices = {};
  if (waiting) notices['/list'] = { count: waiting, label: 'waiting on you' };
  if (scams)
    notices['/defender'] = {
      count: scams,
      label: scams === 1 ? 'possible scam' : 'possible scams'
    };
  return notices;
}

export function groupCount(group: Place['group'], notices: Notices): number {
  return PLACES.reduce(
    (total, p) => total + (p.group === group ? (notices[p.href]?.count ?? 0) : 0),
    0
  );
}
