import { randomInt } from 'node:crypto';
import { memory } from '@uuli/memory';
import { localPreviewUrl } from '../../chats/development.ts';
import { chatAgent, idOf } from '../chat-models.ts';
import { developerFolder, projectKey } from '../folder-defaults.ts';
import { sharingSignal, fullTextAllowed } from '../mcp-grants.ts';
import { shareableCheckout, previewTarget, workflowResults } from '../workflows/results.ts';
import { developmentFor, needsSetup, projectScripts } from './development.ts';
import { manageServer, resultLaunch, resultUrl, stopPreview } from './dev-server.ts';
import { previewSession, resultSession } from './preview-session.ts';
import { sessionOf, type Session } from './session.ts';
import { addable } from './write-scope.ts';
import { staticPreview } from './static-preview.ts';
import { closeTurn, openTurn } from './turn.ts';

type Preview = {
  session: Session;
  line: string;
  cancel: AbortController;
  site?: NonNullable<Awaited<ReturnType<typeof staticPreview>>>;
  timer?: NodeJS.Timeout;
  ready: boolean;
};
const previews = new Map<string, Preview>();
const busy = new Set<string>();

function address(p: Preview) {
  if (p.site) return p.site.url;
  const primary = resultLaunch(p.session)?.row;
  return primary?.ready ? localPreviewUrl(primary.port, primary.launchUrl) : undefined;
}

async function stop(task: string, p: Preview) {
  if (previews.get(task) !== p) return;
  previews.delete(task);
  clearInterval(p.timer);
  p.cancel.abort();
  if (p.site) p.site.close();
  else await stopPreview(p.session.id);
}

export async function currentPreview(
  parent: string,
  line: string,
  task: string,
  folder: string,
  verify = false
) {
  const p = previews.get(task);
  if (!p || p.session.chat !== parent || p.line !== line || p.session.folder !== folder) return;
  const row = p.ready && !p.site ? resultLaunch(p.session)?.row : undefined;
  if (p.ready && ((!p.site && !row) || !(await previewSession(p.session)))) {
    await stop(task, p);
    return;
  }
  const url = p.ready && p.site ? p.site.url : row ? await resultUrl(row, verify) : undefined;
  if (previews.get(task) === p)
    return { id: p.session.id, url, staticPreview: p.site && url ? (true as const) : undefined };
}

export async function controlPreview(
  parent: string,
  line: string,
  task: string,
  action: 'preview' | 'stop' | 'restart',
  control?: string
) {
  const old = previews.get(task);
  if (
    action !== 'preview' &&
    (!old || old.session.chat !== parent || old.line !== line || old.session.id !== control)
  )
    return 'unavailable';
  if (action === 'stop' && old) {
    await stop(task, old);
    return 'stopped';
  }
  if (busy.has(task)) return 'busy';
  busy.add(task);
  try {
    const result = (await workflowResults(parent, line, true)).find((r) => r.task === task);
    if (!result?.copy?.app) return 'unavailable';
    if (action === 'preview' && result.copy.preview) return 'ready';
    if (result.copy.starting) return 'busy';
    const target = await previewTarget(parent, line, task);
    if (!target) return 'unavailable';
    const { tree, paths, access, commit } = target;
    const owner = await chatAgent(parent);
    if (!owner) return 'profile';
    const profile = idOf(owner.agent);
    const developer = await developerFolder(parent, profile, tree.source);
    if (!developer || developer.direct || developer.saved?.scope !== 'folder') return 'developer';
    const grant = developer.saved.identity;
    const signal = sharingSignal();
    const cancel = new AbortController();
    let runningCommand = false;
    let launching = true;
    let reuse: 'ready' | 'busy' | undefined;
    const valid = async () => {
      if (cancel.signal.aborted || signal.aborted) return false;
      const current = await previewTarget(parent, line, task);
      if (
        !current ||
        current.commit !== commit ||
        current.tree.folder !== tree.folder ||
        current.tree.branch !== tree.branch ||
        current.tree.source !== tree.source ||
        paths.some((path) => !current.paths.includes(path))
      )
        return false;
      // A parent launch can win while we check the project or wait for
      // approval. Only release our own lease, never the running app.
      if (launching && action === 'preview') {
        const existing = await current.existing();
        if (existing) {
          reuse = existing.preview ? 'ready' : 'busy';
          return false;
        }
      }
      const agent = await chatAgent(parent);
      if (
        !agent ||
        (runningCommand && agent.pick?.mode === 'plan') ||
        idOf(agent.agent) !== profile ||
        !(await fullTextAllowed(current.access, agent.agent))
      )
        return false;
      const dev = await developerFolder(parent, profile, tree.source);
      if (!dev || dev.direct || dev.saved?.scope !== 'folder' || dev.saved.identity !== grant)
        return false;
      const active = sessionOf(parent);
      const path =
        active?.worktree?.source ??
        active?.folder ??
        (await (await memory()).getSetting<string>(projectKey(parent))) ??
        dev.defaults.project;
      const root = path && addable(path, current.access);
      if (!root || !root.ok || root.path !== tree.source) return false;
      const shared = await shareableCheckout(parent, task, tree.source);
      return (
        shared?.folder === tree.folder && shared.branch === tree.branch && !cancel.signal.aborted
      );
    };
    if (!(await valid())) return reuse ?? 'unavailable';
    if (action === 'restart' && old) {
      if (previews.get(task) !== old) return 'unavailable';
      await stop(task, old);
    }
    if (previews.has(task) || [...previews.values()].some((p) => p.session.folder === tree.folder))
      return 'busy';
    const session = resultSession(parent, tree, valid);
    const p: Preview = { session, line, cancel, ready: false };
    previews.set(task, p);
    try {
      const config = await developmentFor(session);
      const scripts = projectScripts(tree.folder);
      const command = ['dev', 'start', 'serve', 'preview']
        .map((name) => scripts.find((s) => s.endsWith(' run ' + name)))
        .find(Boolean);
      if (!config && !command) {
        if (scripts.length) return 'unsupported';
        p.site = await staticPreview(tree.folder, paths, valid);
        if (!p.site) return reuse ?? 'unsupported';
        if (cancel.signal.aborted) {
          p.site.close();
          return 'stopped';
        }
      } else {
        runningCommand = true;
        if ((await chatAgent(parent))?.pick?.mode === 'plan') return 'plan';
        if (
          config &&
          (config.launch.trusted ||
            needsSetup(tree.folder, config.launch) ||
            config.launch.services.some(
              (s) => s.credentials.length || s.files.length || s.internet
            ))
        )
          return 'unsupported';
        const launch = AbortSignal.any([signal, cancel.signal, AbortSignal.timeout(120000)]);
        const turn = openTurn({
          chat: parent,
          agent: owner.agent,
          mode: 'approve',
          access,
          firstLine: 1,
          now: new Date(),
          signal: launch
        });
        if (!turn) return 'unavailable';
        try {
          if (!turn.write) return 'unavailable';
          turn.write.session = session;
          turn.write.canPreview = true;
          turn.write.macCommand = { signal: launch, decision: () => {} };
          const result = await manageServer(
            turn,
            config
              ? { action: 'start', configuration: config.launch.name }
              : {
                  action: 'start',
                  command,
                  port: process.platform === 'darwin' ? undefined : randomInt(49152, 65536)
                }
          );
          if (cancel.signal.aborted) return 'stopped';
          if (reuse) return reuse;
          if (turn.write.previewIntent?.declined) return 'declined';
          if (result.actionOutcome !== 'changed') return 'failed';
        } finally {
          closeTurn(turn);
        }
      }
      if (!address(p) || !(await previewSession(session))) return reuse ?? 'failed';
      launching = false;
      p.ready = true;
      p.timer = setInterval(() => {
        if (!address(p)) void stop(task, p);
        else if (p.site)
          void previewSession(session)
            .then((active) => {
              if (!active) return stop(task, p);
            })
            .catch(() => stop(task, p));
      }, 2000);
      p.timer.unref();
      return 'ready';
    } finally {
      if (!p.ready) await stop(task, p);
    }
  } catch {
    return 'failed';
  } finally {
    busy.delete(task);
  }
}
