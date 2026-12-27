import { railPlaces, type Place } from './places.ts';

export const shortcutKey = 'uuli-sidebar-shortcuts-v1';
const chats: Place = {
  href: '/chats',
  label: 'Chats and runs',
  icon: 'chat-bubble',
  group: 'you',
  words: [],
  help: 'Open chats and runs'
};
export const projects: Place = {
  href: '/projects',
  label: 'Projects',
  icon: 'box',
  group: 'you',
  words: [],
  help: 'Browse projects'
};
export const defaults = railPlaces.flatMap((p) =>
  p.href === '/list' ? [p, chats, projects] : [p]
);

/** Only route IDs from this device's catalog can ever be navigation targets. */
export function shortcuts(places: Place[], saved: unknown) {
  const catalog = [
    ...defaults,
    ...places.filter((p) => p.group !== 'app' && !defaults.some((d) => d.href === p.href))
  ];
  const known = new Map(catalog.map((p) => [p.href, p]));
  const ids =
    Array.isArray(saved) && saved.every((v) => typeof v === 'string')
      ? saved
      : defaults.map((p) => p.href);
  const shown = [...new Set(ids)].flatMap((id) => known.get(id) ?? []);
  const primary = shown.length || !ids.length ? shown : defaults;
  return { primary, more: catalog.filter((p) => !primary.includes(p)) };
}
export function moveShortcut(items: Place[], from: number, to: number) {
  if (from === to || Math.min(from, to) < 0 || Math.max(from, to) >= items.length) return items;
  const result = items.slice();
  result.splice(to, 0, ...result.splice(from, 1));
  return result;
}
