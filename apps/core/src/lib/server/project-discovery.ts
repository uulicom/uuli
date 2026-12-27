import { basename } from 'node:path';
import type { AccessChoice } from '@uuli/contract';
import { folderOf, listTranscripts, SESSION_APPS, type Transcript } from '@uuli/funnel';
import { memory } from '@uuli/memory';
import type { Continuations, FoundProject, ProjectDiscovery } from '../chats/project-discovery.ts';
import { canContinue, continuations, handoff, projectScope } from './project-continuations.ts';
import { isScratchCopy, readHome } from './homes.ts';
import { knownProfiles } from './live/ai-sessions.ts';

const blank = (status: ProjectDiscovery['status']): ProjectDiscovery => ({
  status,
  projects: [],
  manual: [],
  sessions: []
});

// Keep one very active provider from crowding out the others. The shared session
// reader verifies files and extracts the working folder. No messages are returned.
const PER_APP = 200;
const RECENT = 12;

function sessionsAt(home: string, access: AccessChoice, signal: AbortSignal, recent = false) {
  return listTranscripts(home, {
    signal,
    continuations: recent,
    profiles: knownProfiles([access.agent]),
    links: !isScratchCopy() && !process.env.UULI_SCAN_HOME
  });
}

export async function discoverContinuations(
  signal: AbortSignal,
  token?: string
): Promise<Continuations> {
  const mem = await memory();
  const access = await mem.getSetting<AccessChoice>('access');
  if (!canContinue(access)) return { status: 'disabled', items: [] };
  const home = readHome();
  if (!home) return { status: 'unavailable', items: [] };
  const all = await sessionsAt(home, access, signal, true);
  const found = await continuations(all, access, signal, token, true);
  if (JSON.stringify(await mem.getSetting('access')) !== JSON.stringify(access))
    return { status: 'disabled', items: [] };
  if (token && found.length !== 1) return { status: 'stale', items: [] };
  return {
    status: 'ready',
    items: found.map(({ row }) => (token && !row.ownerChat ? { ...row, draft: handoff(row) } : row))
  };
}

/** A path selects a single project's session references. It never selects a file to open. */
export async function discoverProjects(
  signal: AbortSignal,
  path?: string
): Promise<ProjectDiscovery> {
  const mem = await memory();
  const access = await mem.getSetting<AccessChoice>('access');
  if (
    !access?.liveReads ||
    access.privateMode ||
    !access.sources?.agents ||
    (path && !access.aiReadsText)
  )
    return blank('disabled');
  const home = readHome();
  if (!home) return blank('unavailable');
  const scope = await projectScope(home, access);
  const sessions = await sessionsAt(home, access, signal);
  signal.throwIfAborted();
  const manual = new Set<string>();
  const counts = new Map<string, number>();
  const ids = new Map<string, number>();
  const candidates: Transcript[] = [];
  for (const t of sessions) {
    ids.set(t.id.toLowerCase(), (ids.get(t.id.toLowerCase()) ?? 0) + 1);
    if (t.parent) continue;
    if (t.app === 'cursor' || t.app === 'agy') {
      manual.add(SESSION_APPS[t.app]);
      continue;
    }
    const count = counts.get(t.app) ?? 0;
    if (count >= PER_APP) continue;
    counts.set(t.app, count + 1);
    candidates.push(t);
  }
  const result = blank('ready');
  const projects = new Map<string, FoundProject>();
  const checked = new Map<string, FoundProject | null>();
  for (let i = 0; i < candidates.length; i += 8) {
    signal.throwIfAborted();
    const batch = candidates.slice(i, i + 8);
    const folders = await Promise.all(batch.map((t) => folderOf(t, signal)));
    for (const [index, t] of batch.entries()) {
      const raw = folders[index];
      if (!raw) continue;
      let project = checked.get(raw);
      if (project === undefined) {
        const folder = scope.inspect(raw);
        if (!folder?.ok || folder.managed) {
          checked.set(raw, null);
          continue;
        }
        const key = process.platform === 'win32' ? folder.path.toLowerCase() : folder.path;
        project = projects.get(key) ?? {
          path: folder.shown,
          name: basename(folder.path),
          providers: []
        };
        checked.set(raw, project);
        projects.set(key, project);
      }
      if (!project) continue;
      const provider = SESSION_APPS[t.app];
      if (!project.providers.includes(provider)) project.providers.push(provider);
      // read_ai_session resolves by ID across providers. Omit ambiguous references.
      if (path === project.path && ids.get(t.id.toLowerCase()) === 1) {
        result.sessions.push({ provider, id: t.id, updatedAt: t.mtime });
      }
    }
    if (path && result.sessions.length >= RECENT) break;
  }
  signal.throwIfAborted();
  if (!path) {
    result.projects = [...projects.values()];
    result.manual = [...manual];
  } else result.sessions = result.sessions.slice(0, RECENT);
  // A permission change during a large scan takes effect before showing any result.
  const current = await mem.getSetting<AccessChoice>('access');
  return JSON.stringify(current) === JSON.stringify(access) ? result : blank('disabled');
}
