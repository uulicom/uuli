import { artifactFamilies, type Artifact } from '@uuli/remote-protocol';
import type { Project, ReturningChat } from '../chats/projects.ts';
import type { Continuation } from '../chats/project-discovery.ts';

export type Origin = 'Uuli' | 'AI sessions' | 'My Artifacts';
export type Recent = {
  origin: Origin;
  key: string;
  title: string;
  when: number;
  hint: string;
  path?: string;
  project?: Project;
  owner?: string;
  unfinished?: boolean;
} & ({ href: string; session?: never } | { href?: never; session: Continuation });

export function recentWork(
  chats: ReturningChat[],
  projects: Project[],
  pages: Artifact[],
  sessions: Continuation[]
): Recent[] {
  const rows: Recent[] = [];
  for (const c of chats) {
    const project = projects.find((p) => p.id === c.project);
    rows.push({
      key: 'chat:' + c.id,
      origin: 'Uuli',
      title: c.title,
      when: c.updatedAt,
      owner: c.id,
      project,
      path: project?.path,
      unfinished: !!(c.draft || c.branch),
      hint:
        [c.draft && 'Unsent draft', project?.name, c.branch && 'Working copy', c.branch]
          .filter(Boolean)
          .join(' · ') || 'Uuli chat',
      href: '/chats/' + c.id + (c.branch ? '?continueWork=1' : '')
    });
  }
  for (const [page] of artifactFamilies(pages))
    rows.push({
      key: 'page:' + page.id,
      origin: 'My Artifacts',
      title: page.title,
      when: Date.parse(page.saved),
      hint: 'My Artifacts',
      owner: page.chatId,
      href: '/artifacts#' + page.id
    });
  for (const s of sessions)
    rows.push({
      key: 'ai:' + s.token,
      origin: 'AI sessions',
      title: s.title || s.name,
      when: s.updatedAt,
      session: s,
      owner: s.ownerChat,
      path: s.path,
      project: projects.find((p) => p.path === s.path),
      hint: [
        s.provider,
        s.ownerChat
          ? 'Uuli working copy'
          : s.location === 'missing'
            ? 'Folder moved'
            : s.title && s.name
      ]
        .filter(Boolean)
        .join(' · ')
    });
  return rows.filter((r) => Number.isFinite(r.when)).sort((a, b) => b.when - a.when);
}

// The compact list can group related results. Explicit searches must always
// expose every match, even two sessions with identical names and paths.
export function findRecent(rows: Recent[], filter: Origin | 'All', query: string) {
  const terms = query.toLowerCase().trim().split(/\s+/);
  return rows.filter((row) => {
    if (filter !== 'All' && row.origin !== filter) return false;
    const words = [row.title, row.hint, row.path, row.origin, row.project?.name]
      .join(' ')
      .toLowerCase();
    return terms.every((word) => words.includes(word));
  });
}
export function highlights(rows: Recent[], now = Date.now()) {
  const fresh = rows.filter((row) => now - row.when < 30 * 86400000);
  const first = fresh.find((row) => row.unfinished && now - row.when < 7 * 86400000) ?? fresh[0];
  if (!first) return [];
  const rest = fresh.filter((row) => row !== first && (!row.owner || row.owner !== first.owner));
  const second = rest.find((row) => row.origin !== first.origin) ?? rest[0];
  return second ? [first, second] : [first];
}

// Provider history can help a new user get started, but does not imply prior use of Uuli.
export function homeHighlights(rows: Recent[], now = Date.now()) {
  const own = rows.filter((row) => row.origin !== 'AI sessions');
  const named = (r: Recent) =>
    r.origin !== 'Uuli' || !!r.project || (r.title.trim() && r.title !== 'New chat');
  const pick = (choices: Recent[]) =>
    highlights(choices.filter(named), now)[0] ?? highlights(choices, now)[0];
  const first = pick(own);
  if (!first) return [];
  const other = rows.filter((row) => row !== first && (!first.owner || row.owner !== first.owner));
  const second = pick(other);
  return second ? [first, second] : [first];
}

// Local suggestions only. The user's normal Send action is never intercepted.
export function resumeMatches(rows: Recent[], message: string, now = new Date()) {
  const text = message.toLowerCase();
  if (
    !/\b(?:pick (?:it )?up|left off|resume|continue|back to|working on|work i was doing)\b/.test(
      text
    )
  )
    return [];
  const provider = /\b(claude|codex|antigravity)\b/.exec(text)?.[1];
  const words = new Set(text.match(/[\p{L}\p{N}]{3,}/gu) ?? []);
  for (const word of 'the and was doing with work working project session pick yesterday today resume from back this last can you where left off continue please could chat claude code codex antigravity'.split(
    ' '
  ))
    words.delete(word);
  const day = new Date(now);
  if (text.includes('yesterday')) day.setDate(day.getDate() - 1);
  return rows
    .flatMap((row) => {
      if (provider && !row.session?.provider.toLowerCase().includes(provider)) return [];
      if (
        /\b(today|yesterday)\b/.test(text) &&
        new Date(row.when).toDateString() !== day.toDateString()
      )
        return [];
      const label = [row.title, row.project?.name, row.path, row.hint].join(' ').toLowerCase();
      const score = [...words].filter((w) => label.includes(w)).length;
      if (words.size && !score) return [];
      return [{ row, score }];
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, 4)
    .map((r) => r.row);
}
