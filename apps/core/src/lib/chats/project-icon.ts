import type { IconName } from '../ui/Icon.svelte';

// Repository metadata selects a bundled symbol or one emoji. It never names a file, URL or saved image.
const symbols = [
  'trees',
  'layers',
  'camera',
  'key',
  'box',
  'gamepad',
  'rocket',
  'code',
  'book',
  'terminal',
  'server',
  'globe',
  'image',
  'heart',
  'sparkle',
  'briefcase',
  'bolt',
  'home',
  'app',
  'branch',
  'calendar',
  'store',
  'people',
  'film',
  'folder',
  'plug'
] as const satisfies readonly IconName[];
const emoji =
  /^\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?(?:\u200D\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?)*$/u;

export function validRepoIcon(value: string) {
  return (
    typeof value === 'string' &&
    value.length <= 32 &&
    (symbols.some((s) => s === value) || emoji.test(value))
  );
}

export function validProjectIcon(value: string) {
  return typeof value === 'string' && (value === '' || /^avatar:[0-9a-f]{64}$/.test(value));
}

export const previewPrefix = 'data:image/png;base64,';

const themes = [
  'bg-accent-surface text-accent-label',
  'bg-status-success-surface text-status-success-label',
  'bg-status-caution-surface text-status-caution-label',
  'bg-status-busy/10 text-status-busy'
];

const byName = [
  [/christmas|forest|garden|tree/, 'trees'],
  [/game|arcade/, 'gamepad'],
  [/photo|camera/, 'camera'],
  [/website|web app|homepage/, 'globe'],
  [/server|backend/, 'server'],
  [/key|auth/, 'key']
] as const;

export function projectMark(name: string, icon = '') {
  const key = name.trim().toLowerCase();
  let hash = 0;
  for (const char of key) hash = (Math.imul(hash, 31) + char.codePointAt(0)!) >>> 0;
  const proposed = validRepoIcon(icon) ? icon : '';
  const defaults = ['layers', 'bolt', 'box', 'rocket', 'sparkle', 'briefcase'] as const;
  return {
    emoji: emoji.test(proposed) ? proposed : '',
    symbol:
      symbols.find((s) => s === proposed) ??
      byName.find(([test]) => test.test(key))?.[1] ??
      defaults[hash % defaults.length],
    theme: themes[(hash >>> 3) % themes.length]
  };
}
