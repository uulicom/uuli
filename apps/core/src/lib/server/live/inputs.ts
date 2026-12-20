// Only files this chat made. No arbitrary file paths or history bytes enter the renderer.
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { basename } from 'node:path';
import { cloudOnly } from '@uuli/platform';
import { record } from '../diagnostics.ts';
import { setsOf } from './changes.ts';
import { hashOf } from './journal.ts';
import { check, titlesOnlyAt } from './scope.ts';
import type { LiveTurn } from './turn.ts';
import { checkWrite } from './write-scope.ts';

const limit = 24 * 1024 * 1024;

export async function savedInputs(turn: LiveTurn, names: string[]) {
  const fail = (why: 'unavailable' | 'changed' | 'large' | 'pending' | 'ambiguous') => {
    record('file.reuse', { outcome: why });
    return {
      unavailable:
        'Use only a file already created and saved in this chat. Check its name and file access.',
      changed: 'The file has changed or is missing. Ask which version to use before proceeding.',
      large: 'Use at most eight files totaling 24 MB.',
      pending: 'A source is waiting for review. Ask the user to finish the review first.',
      ambiguous: 'Several saved files share that name. Use the full path.'
    }[why];
  };
  const w = turn.write;
  if (
    !turn.tools.files ||
    !turn.access?.liveReads ||
    turn.access.aiReadsText === false ||
    !w ||
    !turn.chat ||
    turn.chat !== w.chat ||
    turn.closed ||
    turn.signal.aborted
  )
    return fail('unavailable');
  if (names.length > 8) return fail('large');
  const items = setsOf(w.chat)
    .flatMap((s) => s.items)
    .filter((i) => i.state === 'applied' || i.state === 'waiting');
  const data: Buffer[] = [];
  let left = limit;
  for (const name of names) {
    const paths = new Set(
      items
        .filter((i) => i.shown === name || i.path === name || basename(i.path) === name)
        .map((i) => i.path)
    );
    if (paths.size > 1) return fail('ambiguous');
    const [path] = paths;
    if (!path) return fail('unavailable');
    const history = items.filter((i) => i.path === path || i.to === path);
    if (history.some((i) => i.state === 'waiting')) return fail('pending');
    const item = history.at(-1);
    if (!item?.last || item.path !== path || !['create', 'write', 'edit'].includes(item.kind))
      return fail('unavailable');
    // A text edit is eligible only if every byte descends from this chat's own output.
    let previous: string | null = null;
    for (const i of history) {
      const owned: boolean = !!(
        i.doc?.generated ||
        (i.kind === 'create' && !i.binary) ||
        (i.kind === 'write' && !i.binary) ||
        (i.kind === 'edit' && previous && previous === i.base) ||
        i.doc?.authored
      );
      previous = owned ? (i.last ?? null) : null;
    }
    if (!previous) return fail('unavailable');
    const read = check(path, turn.access);
    const write = checkWrite(path, turn.access, w.roots, true);
    if (
      !read.ok ||
      !write.ok ||
      read.path !== path ||
      write.path !== path ||
      titlesOnlyAt(path, turn.access)
    )
      return fail('unavailable');
    try {
      if ((await cloudOnly([path])).has(path)) return fail('unavailable');
      const f = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const info = await f.stat();
        if (!info.isFile()) return fail('unavailable');
        if (info.size > left) return fail('large');
        const bytes = Buffer.alloc(info.size);
        let at = 0;
        while (at < bytes.length) {
          const n = await f.read(bytes, at, bytes.length - at, at);
          if (!n.bytesRead) return fail('changed');
          at += n.bytesRead;
        }
        if (
          hashOf(bytes) !== previous ||
          (await f.stat()).size !== info.size ||
          item.state !== 'applied' ||
          item.last !== previous
        )
          return fail('changed');
        left -= bytes.length;
        data.push(bytes);
      } finally {
        await f.close();
      }
    } catch {
      return fail('changed');
    }
  }
  record('file.reuse', { outcome: 'ready' });
  return data;
}

// A review can change after the reply that describes it. Only repeat names already
// carried in the summary, never paths, contents, or a claim about the disk today.
export function compactedFileReviews(
  chat: string,
  summary: string,
  sets: Pick<import('./changes.ts').ChangeSet, 'chat' | 'message' | 'items'>[] = setsOf(chat)
) {
  const receipts = new Map<string, string | null>();
  for (const set of sets) {
    if (set.chat !== chat || !set.message) continue;
    for (const item of set.items) {
      if (!item.doc?.generated || item.previewOnly) continue;
      const name = basename(item.path);
      if (!name || name.length > 160 || /[\r\n]/.test(name) || !summary.includes(name)) continue;
      const literal = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (
        !new RegExp(
          String.raw`(?<![\p{L}\p{N}_.-])${literal}(?![\p{L}\p{N}_-]|\.[\p{L}\p{N}])`,
          'u'
        ).test(summary)
      )
        continue;
      const state =
        item.state === 'applied'
          ? 'saved'
          : item.state === 'waiting'
            ? 'awaiting review'
            : item.state;
      receipts.set(name, receipts.has(name) ? null : state);
    }
  }
  return Array.from(receipts)
    .flatMap(([name, state]) => (state ? [name + ' (' + state + ')'] : []))
    .slice(-8);
}
