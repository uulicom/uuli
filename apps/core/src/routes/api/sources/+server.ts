import { profileIssue } from '#lib/server/profile-permissions.ts';
import { installationChoices } from '#lib/server/ai/provider-install.ts';
import { existsSync } from 'node:fs';
import { lstat, readdir } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { json } from '@sveltejs/kit';
import type { AccessChoice, AgentCli } from '@uuli/contract';
import { defaultProfileDir, describeSources, detectAgents, profileLabelFor } from '@uuli/funnel';
import { memory } from '@uuli/memory';
import { sourceTile } from '#lib/switches.ts';
import { modelsPresent } from '@uuli/models';
import { os, redirectedFolder, userFolder } from '@uuli/platform';
import { discardFront } from '#lib/server/sources/front.ts';
import { ownProfileDir } from '#lib/server/agent-env.ts';
import type { WelcomeAgent } from '#lib/api.ts';
import { findCodeFolders } from '#lib/server/code-folders.ts';
import { limitedToHome, NO_HOME, readHome, windowsSample } from '#lib/server/homes.ts';

/** The everyday places the access screen offers, by the name the person sees. */
const EVERYDAY = [
  { name: 'Downloads', folder: 'downloads' },
  { name: 'Desktop', folder: 'desktop' },
  { name: 'Documents', folder: 'documents' }
] as const;

/** Sum transcript file sizes from directory entries, without opening a session or following links. */
async function transcriptBytes(cli: AgentCli, profile: string): Promise<number> {
  if (cli === 'ollama' || cli === 'lmstudio') return 0;
  const roots =
    cli === 'claude'
      ? ['projects']
      : cli === 'agy'
        ? ['conversations']
        : ['sessions', 'archived_sessions'];
  const pending: string[] = [];
  for (const root of roots) {
    const path = join(profile, root);
    if ((await lstat(path).catch(() => null))?.isDirectory()) pending.push(path);
  }
  let bytes = 0;
  while (pending.length) {
    const dir = pending.pop()!;
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) pending.push(path);
      else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
        const file = await lstat(path).catch(() => null);
        if (file?.isFile()) bytes += file.size;
      }
    }
  }
  return bytes;
}

/**
 * What the access screen offers: the sources, the agents found, everyday folders and code folders.
 * With an AI saved, `savedLogin` is its login's label as its choice names it, worked out here
 * because no client file may import the funnel; null with none saved.
 */
export async function GET(event?: { url: URL }) {
  // The home this copy reads, so a sandbox or a scratch copy never lists the real AI logins.
  if (event?.url.searchParams.has('choices')) return json(await readChoices());
  const home = readHome() ?? NO_HOME;
  if (event?.url.searchParams.has('agents')) {
    const [agents, access] = await Promise.all([
      detectAgents({ home, foldersOnly: true }),
      memory().then((mem) => mem.getSetting<AccessChoice>('access'))
    ]);
    const saved = access?.agent;
    // Discovery never starts a CLI. Only a successful live check lights a card.
    const clients: WelcomeAgent[] = await Promise.all(
      agents.map(async (agent) => {
        const profiles: WelcomeAgent['profiles'] = [];
        for (const profile of agent.profiles) {
          const standard = defaultProfileDir(home, agent.cli);
          if (!ownProfileDir(profile.dir, home)) {
            if (agent.path && profile.dir === standard && !existsSync(standard)) {
              profiles.push({
                ...profile,
                connected: false,
                primary: false,
                transcriptBytes: 0,
                setup:
                  agent.cli === 'ollama' || agent.cli === 'lmstudio'
                    ? undefined
                    : agent.cli === 'grok'
                      ? 'grok login'
                      : agent.cli === 'agy'
                        ? 'agy login'
                        : agent.cli === 'claude'
                          ? 'claude auth login'
                          : 'codex login'
              });
            } else if (agent.path && home !== NO_HOME) {
              profiles.push({
                ...profile,
                account: null,
                connected: false,
                primary: false,
                transcriptBytes: 0,
                issue: await profileIssue(home, profile.dir)
              });
            }
            continue;
          }
          profiles.push({
            ...profile,
            connected: false,
            setup:
              agent.cli === 'grok' &&
              !existsSync(join(profile.dir, 'auth.json')) &&
              !process.env.XAI_API_KEY
                ? profile.dir === standard
                  ? 'grok login'
                  : 'Sign in'
                : undefined,
            primary: saved?.cli === agent.cli && (saved.profileDir ?? standard) === profile.dir,
            transcriptBytes: await transcriptBytes(agent.cli, profile.dir)
          });
        }
        return { ...agent, profiles };
      })
    );
    return json(access?.privateMode ? clients : installationChoices(clients));
  }
  // A scratch copy offers only folders inside its own home, never this Mac's.
  const scratch = limitedToHome();
  // Everyday folders where the system keeps them (OneDrive may move them on Windows); code
  // folders found where repositories really are.
  const everyday = (
    await Promise.all(
      EVERYDAY.map(async ({ name, folder }) => {
        const path = scratch ? join(home, name) : await userFolder(folder);
        const redirected = !scratch && (await redirectedFolder(path, home));
        return { name, path, kind: 'everyday' as const, ...(redirected ? { redirected } : {}) };
      })
    )
  ).filter((f) => f.redirected || existsSync(f.path));
  const code = (await findCodeFolders())
    .filter((c) => !scratch || c.path.startsWith(home + sep))
    .filter((c) => !everyday.some((e) => e.path === c.path))
    .map((c) => ({ ...c, kind: 'code' as const }));
  // Two redirected known folders can have the same path. Offer the physical folder once.
  const folders = [...new Map([...everyday, ...code].map((f) => [f.path, f])).values()];
  const mem = await memory();
  const [agents, saved] = await Promise.all([
    detectAgents({ home }),
    mem.getSetting<AccessChoice>('access')
  ]);
  // A choice saved with no folder is the app's default login: named by that folder, as each
  // found login is, so Settings and the start screen find it among the logins.
  const agent = saved?.agent;
  return json({
    sources: describeSources().filter(
      (s) => !windowsSample() || ['files', 'browser', 'messages'].includes(s.kind)
    ),
    agents,
    folders,
    saved:
      saved && agent && !agent.profileDir
        ? { ...saved, agent: { ...agent, profileDir: defaultProfileDir(home, agent.cli) } }
        : saved,
    savedLogin: saved?.agent ? profileLabelFor(saved.agent, home) : null,
    models: modelsPresent()
  });
}

/** The editable source choices. Settings need not discover AI logins or scan folders. */
async function readChoices() {
  const access = await (await memory()).getSetting<AccessChoice>('access');
  return {
    options: describeSources().filter(sourceTile),
    selected: access?.sources ?? {},
    documents: !!access?.deep?.documents,
    searches: !!access?.deep?.searches
  };
}

/** Save just the pressed switch, preserving the rest of the setup and other simultaneous choices. */
export async function PATCH({ request }: { request: Request }) {
  const change = await request.json().catch(() => null);
  if (typeof change?.on !== 'boolean')
    return json({ error: 'Choose a source and whether to read it.' }, { status: 400 });
  const { source, detail, on } = change;
  const tile = describeSources().some((s) => s.kind === source && sourceTile(s));
  if (
    !(tile && detail === undefined) &&
    !(source === undefined && (detail === 'documents' || detail === 'searches'))
  )
    return json({ error: 'Unknown source setting.' }, { status: 400 });
  const mem = await memory();
  if (!(await mem.getSetting<AccessChoice>('access')))
    return json({ error: 'Finish setup first.' }, { status: 409 });
  await mem.mergeSetting(
    'access',
    {},
    tile ? { field: 'sources', set: { [source]: on } } : { field: 'deep', set: { [detail]: on } }
  );
  // Switching off and back on between desktop samples must still end the old stretch.
  if (os === 'linux' && !on) {
    if (source === 'apps') discardFront();
    else if (source === 'browser' || detail === 'searches') discardFront('browser-titles');
  }
  return json(await readChoices());
}
