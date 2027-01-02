import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { createTwoFilesPatch } from 'diff';
import type { z } from 'zod';
import { memory } from '@uuli/memory';
import type { AccessChoice } from '@uuli/contract';
import type { Step, GeneratedImage } from '../../chats/progress.ts';
import { localChatImage, readChatImage, MAX_IMAGES } from '../chat-media.ts';
import { treeKey } from '../folder-defaults.ts';
import { fullTextAllowed } from '../mcp-grants.ts';
import { sessionOf } from '../live/session.ts';
import { check as scope, titlesOnlyAt } from '../live/scope.ts';
import { linked, workflowChanges, type Worktree } from '../live/worktree.ts';
import { workerPermissionsCurrent } from '../live/worker-grants.ts';
import { said, type LiveRead } from '../live/lines.ts';
import type { LiveTurn } from '../live/turn.ts';
import { workers } from './active.ts';
import type { Task, Run } from './store-types.ts';
import type { check } from './tools.ts';
import { workerJson } from './telemetry.ts';
import { page } from './team-context.ts';

type Request = z.infer<typeof check>;
const unavailable = (
  message = 'Worker evidence unavailable. Check the run, attempt and access.'
) => ({ ...said(message), refused: true as const });
export function relativeArtifact(path: string) {
  return (
    path.length > 0 &&
    !/[\\:\x00-\x1f]/.test(path) &&
    path.split('/').every((p) => p && !p.startsWith('.') && !/^keychains?$/i.test(p))
  );
}
function permitted(tree: Worktree, path: string, access: AccessChoice) {
  if (!relativeArtifact(path)) return false;
  const file = join(tree.folder, path);
  const checked = scope(file, access);
  return (
    checked.ok &&
    checked.path === file &&
    !titlesOnlyAt(file, access) &&
    !titlesOnlyAt(join(tree.source, path), access)
  );
}

export async function textArtifact(path: string) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (
      !info.isFile() ||
      info.nlink !== 1 ||
      info.size > 2 * 1024 * 1024 ||
      (await realpath(path)) !== path
    )
      return;
    const bytes = Buffer.alloc(info.size);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) return;
      offset += bytesRead;
    }
    const after = await file.stat();
    if (after.ctimeMs !== info.ctimeMs || bytes.includes(0)) return;
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } finally {
    await file.close();
  }
}
const digest = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
export function comparison(a: string, b: string) {
  return {
    same: a === b,
    first: digest(a),
    second: digest(b),
    patch:
      a === b
        ? ''
        : (createTwoFilesPatch('first', 'second', a, b, undefined, undefined, {
            timeout: 500,
            maxEditLength: 5000
          }) ?? 'Large difference. Read each file separately.')
  };
}

export async function workerEvidence(
  turn: LiveTurn,
  run: Run,
  tasks: Task[],
  input: Request,
  project: string | undefined,
  current: () => Promise<boolean>
): Promise<LiveRead> {
  const task = tasks.find((t) => t.id === input.resultFor);
  const child = task?.child_chat_id;
  const permissions = run.stages[0]?.permissions;
  const valid = (t: Task) =>
    !!permissions &&
    t.run_id === run.id &&
    !!t.child_chat_id &&
    workerPermissionsCurrent(permissions, t.child_chat_id);
  if (
    !task ||
    !child ||
    !valid(task) ||
    run.parent_chat_id !== turn.chat ||
    (input.attempt !== undefined && input.attempt !== task.stage_attempt)
  )
    return unavailable();
  const mem = await memory();
  const access = await mem.getSetting<AccessChoice>('access');
  if (!access?.liveReads || !(await fullTextAllowed(access, turn.agent))) return unavailable();
  const still = async () => {
    const next = await mem.getSetting<AccessChoice>('access');
    return (
      !!next?.liveReads &&
      JSON.stringify(next) === JSON.stringify(access) &&
      (await fullTextAllowed(next, turn.agent)) &&
      (await current()) &&
      valid(task) &&
      !turn.closed &&
      !turn.signal.aborted
    );
  };
  const send = async (value: unknown) =>
    (await still()) ? page(workerJson(value), input.offset ?? 0) : unavailable();
  const live = workers.get(child);
  const worker = live?.task.id === task.id && live.run.id === run.id ? live : undefined;
  const session = sessionOf(child);
  const { previewRows, previewOutput } = await import('../live/dev-server.ts');
  const previews = () =>
    previewRows().filter((p) => p.chat === child && p.session === session?.id && !p.trusted);
  const view = input.evidence;
  const images = async (chat: string) =>
    (
      await mem.db.query<{ id: string; created_at: Date; images: GeneratedImage[] }>(
        "select id,created_at,trail->'images' as images from chat_messages where chat_id=$1 and role='uuli' and not failed and trail ? 'images' order by created_at desc,id desc limit 100",
        [chat]
      )
    ).rows;
  if (view === 'delivery') {
    const { reviewStatus } = await import('../image-review.ts');
    const status = await reviewStatus(run.parent_chat_id, run.id);
    // Never let a later reply stand in for a different set of requested screens.
    const ids = new Set(status?.receipts.map((r) => r.imageId));
    const requested = new Set(input.paths);
    const matches =
      !requested.size || (requested.size === ids.size && [...requested].every((id) => ids.has(id)));
    const delivery = {
      ...status,
      ready: matches && !!status?.ready,
      matches,
      unknown: [...requested].filter((id) => !ids.has(id))
    };
    return send({
      expected: status?.expected,
      rendered: status?.rendered,
      pending: status?.pending,
      failed: status?.failed,
      ready: delivery.ready,
      delivery,
      state:
        'Counts and receipts cover the current review for this run. A mismatch, pending or absent receipt does not mean display failed. Rendered means decoded and laid out, never human approval.',
      saved: requested.size ? undefined : await images(run.parent_chat_id)
    });
  }
  if (view === 'history' || view === 'logs') {
    const steps = (list: Step[] | null | undefined) =>
      list
        ?.filter(
          (s) =>
            s.kind !== 'think' && (view === 'history' || s.kind === 'command' || s.kind === 'check')
        )
        .map(({ kind, text, detail, failed, native }) => ({
          kind,
          text,
          detail,
          failed,
          exit: native?.exit,
          output: native?.output
        }));
    const rows = await mem.db.query<{
      id: string;
      created_at: Date;
      text: string;
      steps: Step[] | null;
    }>(
      "select id,created_at,text,trail->'steps' as steps from chat_messages where chat_id=$1 and role='uuli' and coalesce(trail->>'internalPrompt','false')!='true' order by created_at desc,id desc limit 100",
      [child]
    );
    return send({
      inProgress: steps(worker?.liveSteps?.()),
      activity: worker?.activity,
      checks: worker?.checks ?? task.receipt?.checks,
      previews:
        view === 'logs'
          ? previews().map((p) => ({
              port: p.port,
              log: previewOutput(child, p.session, p.launchId ?? p.token, 'tail')
            }))
          : undefined,
      messages: rows.rows.map((r) => ({
        id: r.id,
        at: r.created_at,
        text: view === 'history' ? r.text : undefined,
        steps: steps(r.steps)
      }))
    });
  }
  if (view === 'preview') {
    if (!input.port)
      return send(previews().map(({ port, ready, service }) => ({ port, ready, service })));
    const source = worker?.liveTurn?.deref();
    const write = source?.workflowPreview ?? source?.write;
    if (
      !source ||
      source.closed ||
      !write ||
      !session ||
      write.session?.id !== session.id ||
      !previews().some((p) => p.port === input.port) ||
      !(await still())
    )
      return unavailable('Choose an active worker preview or use saved images.');
    const { inspectPreview } = await import('../live/preview-inspect.ts');
    const result = await inspectPreview(
      { ...source, write, signal: AbortSignal.any([source.signal, turn.signal]) },
      { port: input.port, path: input.paths?.[0] }
    );
    if (!(await still())) return unavailable();

    return result;
  }
  const load = async (t: Task, path?: string) => {
    if (!valid(t) || !project || t.workspace.supersededBy) return;
    const id = t.child_chat_id!;
    const tree = sessionOf(id)?.worktree ?? (await mem.getSetting<Worktree>(treeKey(id)));
    if (
      !tree ||
      tree.source !== project ||
      tree.folder !== t.workspace.checkout ||
      !linked(tree) ||
      titlesOnlyAt(project, access) ||
      (t.workspace.snapshot && tree.branch !== t.workspace.snapshot.branch)
    )
      return;
    if (path && !permitted(tree, path, access)) return;
    const changes = await workflowChanges(
      tree,
      path,
      view === 'diff' ? input.sinceCommit : undefined
    );
    if (!changes) return;
    const files = changes.changedFiles.filter((f) => permitted(tree, f.path, access));
    return { tree, files, commits: changes.commits, patch: changes.patch };
  };
  const paths = input.paths ?? [];
  const path = paths[0];
  const data = await load(task, view === 'diff' ? path : undefined);
  const stamp = (t: Task) => ({
    workerId: t.id,
    attempt: t.stage_attempt,
    recordedCommit: t.workspace.snapshot?.commit,
    finished: t.finished_at,
    status: t.status
  });
  if (view === 'artifacts')
    return send({
      ...stamp(task),
      images: await images(child),
      liveFiles: data?.files,
      commits: data?.commits,
      recordedFiles: task.receipt?.changedFiles,
      previews: previews().map(({ port, service, ready }) => ({ port, service, ready }))
    });
  if (view === 'file' && paths.length === 1) {
    const saved = (await images(child)).flatMap((m) => m.images).find((i) => i.id === path);
    if (saved?.mime === 'image/png' || /\.png$/i.test(path)) {
      const bytes = saved
        ? (await readChatImage(child, path))?.bytes
        : data?.files.some((f) => f.path === path) && linked(data.tree)
          ? await localChatImage(data.tree.folder, path, true).catch(() => undefined)
          : undefined;
      if (
        !bytes ||
        !bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) ||
        input.offset
      )
        return unavailable();
      const report = await send({ ...stamp(task), path, sha256: digest(bytes) });
      if (report.refused) return report;
      return { ...report, actionOutcome: 'read', attachmentPng: bytes };
    }
  }
  if (view === 'images') {
    if (!paths.length || !turn.showImage || input.offset)
      return unavailable('Supply image paths or saved image IDs once, without an offset.');
    const results = [];
    const saved = new Set((await images(child)).flatMap((m) => m.images.map((i) => i.id)));
    const unique = [...new Set(paths)];
    const readSource = async (key: string) =>
      saved.has(key)
        ? (await readChatImage(child, key))?.bytes
        : data?.files.some((f) => f.path === key) && linked(data.tree)
          ? localChatImage(data.tree.folder, key, true).catch(() => undefined)
          : undefined;
    for (const key of unique) turn.trackImage?.(run.id, child + '/' + key, false);
    for (let start = 0; start < unique.length; start += MAX_IMAGES) {
      const batch = [];
      for (const key of unique.slice(start, start + MAX_IMAGES)) {
        batch.push({ key, bytes: await readSource(key) });
      }
      if (!(await still())) return unavailable();
      // A writer may have renamed its final file between discovery and reading.
      if (batch.some((item) => !item.bytes)) {
        await new Promise((resolve) => setTimeout(resolve, 200));
        if (!(await still())) return unavailable();
        for (const item of batch) if (!item.bytes) item.bytes = await readSource(item.key);
        if (!(await still())) return unavailable();
      }
      for (const { key, bytes } of batch) {
        let imageId: string | undefined;
        const status = !bytes
          ? 'missing, restricted or invalid image'
          : turn.showImage(bytes, key, true, (id) => (imageId = id))
            ? 'staged'
            : 'reply full or unavailable';
        if (status === 'staged') turn.trackImage?.(run.id, child + '/' + key, true);
        results.push({
          key,
          imageId,
          status,
          batch: start / MAX_IMAGES + 1,
          sha256: bytes && digest(bytes)
        });
      }
    }
    return send({
      results,
      state:
        'Check delivery with all staged imageIds in paths before requesting visual approval. Retry failed items only.'
    });
  }
  const second = tasks.find((t) => t.id === input.compareWith);
  if (view === 'compare' && second && valid(second) && !path)
    return send(
      await Promise.all(
        [task, second].map(async (t) => ({
          ...stamp(t),
          files: t.receipt?.changedFiles,
          checks: t.receipt?.checks,
          images: await images(t.child_chat_id!)
        }))
      )
    );
  if (!data || paths.length !== 1 || !path || !data.files.some((f) => f.path === path))
    return unavailable('Choose one changed file from artifacts.');
  if (view === 'diff' && input.sinceCommit && data.patch === null) return unavailable();
  if (view === 'diff' && (data.patch || input.sinceCommit))
    return send({ ...stamp(task), path, sinceCommit: input.sinceCommit, patch: data.patch });
  const read = async (tree: Worktree) =>
    linked(tree) ? textArtifact(join(tree.folder, path)).catch(() => undefined) : undefined;
  if (view === 'file' && /\.(pdf|docx?|xlsx|odt|rtf|pptx)$/i.test(path)) {
    const { readFile } = await import('../live/files.ts');
    const { lstat } = await import('node:fs/promises');
    const file = join(data.tree.folder, path);
    const stat = await lstat(file);
    if (!stat.isFile() || stat.nlink !== 1 || !permitted(data.tree, path, access))
      return unavailable();
    const report = await readFile(file, (input.offset ?? 0) + 1, 200, access, undefined, child);
    return (await still()) && linked(data.tree) && permitted(data.tree, path, access)
      ? report
      : unavailable();
  }
  const text = await read(data.tree);
  if (text === undefined) return unavailable('Choose an existing UTF-8 file up to 2 MB.');
  if (view === 'compare') {
    const other = second && (await load(second));
    if (!second || !other?.files.some((f) => f.path === path)) return unavailable();
    const b = await read(other.tree);
    if (b === undefined || !valid(second)) return unavailable();
    return send({ workers: [stamp(task), stamp(second)], path, ...comparison(text, b) });
  }
  return send({ ...stamp(task), path, sha256: digest(text), text });
}
