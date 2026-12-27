import { error } from '@sveltejs/kit';
import { memory } from '@uuli/memory';
import type { AccessChoice } from '@uuli/contract';
import { basename, dirname, extname, join, relative } from 'node:path';
import { inlineVersions } from './inline-creations.ts';
import { livePage, seedName, type Creation } from '../chats/creations.ts';
import { projectSlug } from '../chats/projects.ts';
import { activeChats } from './chats.ts';
import { documentsDrafts } from './drafts.ts';
import { applied, mediaView, newSet, setsOf, type Item } from './live/changes.ts';
import { applyFile, hashOf, image, KEEP_DAYS } from './live/journal.ts';
import { checkWrite, realOfNew, secondLook, writeRoots } from './live/write-scope.ts';
import { check, shown, titlesOnlyAt } from './live/scope.ts';
import { linkSeededProject, checkNewProject, saveSeededProject } from './projects.ts';
import { projectKey } from './folder-defaults.ts';

type Row = { id: string; text: string; created_at: Date; trail: unknown };
type Snapshot = {
  meta: Creation;
  group: string;
  at: number;
  source?: string;
  file?: Item;
  selected?: string;
};
function stale(): never {
  error(409, 'This draft changed or is no longer available. Reopen the conversation.');
}
const versionId = (...values: string[]) => hashOf(JSON.stringify(values));
const denied = 'Allow file access and edits for Uuli Drafts in Settings to save a copy.';
async function draftDirectory() {
  const dir = await documentsDrafts();
  return join(realOfNew(dirname(dir)), basename(dir));
}

async function accessForWrites() {
  const a = await (await memory()).getSetting<AccessChoice>('access');
  if (!a?.liveReads || !a.liveWrites || a.privateMode || a.aiReadsText === false)
    error(403, denied);
  return a;
}

// Source bytes stay where the existing answer or journal owns them. A version ID only
// resolves within one chat. No path, source code or file hash is accepted from the UI.
async function snapshots(chat: string, include: 'all' | 'inline' | 'file' = 'all') {
  const db = (await memory()).db;
  const { rows } = await db.query<Row>(
    `select m.id,m.created_at,m.trail,
  case when $2 and (m.text ilike '%</html>%' or m.text ilike '%</svg>%') then m.text else '' end as text
  from chat_messages m join chats c on c.id=m.chat_id
  where m.chat_id=$1 and c.archived_at is null and m.role='uuli' and not m.failed
  order by m.created_at,m.id`,
    [chat, include !== 'file']
  );
  const entries: Snapshot[] = [];
  const history = new Map<string, string>();
  if (include !== 'file')
    for (const line of rows) {
      if (!line.text) continue;
      for (const { source, selected, group, ...meta } of inlineVersions(chat, line, history)) {
        entries.push({
          group,
          at: new Date(line.created_at).getTime(),
          source,
          selected,
          meta: {
            ...meta,
            ...(meta.file === 'index.html' ? { live: livePage(source) } : {}),
            version: 0,
            current: false
          }
        });
      }
    }
  if (include !== 'inline') {
    const valid = new Set(rows.map((row) => row.id));
    const dir = await draftDirectory();
    const owned = new Map<string, { last: string; group: string }>();
    for (const set of setsOf(chat)) {
      if (!set.message || !valid.has(set.message) || set.mode === 'session' || set.workerTask)
        continue;
      for (const item of set.items) {
        if (item.previewOnly || item.state !== 'applied' || dirname(item.path) !== dir) continue;
        const ext = extname(item.path).toLowerCase().slice(1);
        const file = seedName(ext);
        if (!file) continue;
        // Never turn an edit of the user's unrelated file into a chat-owned creation.
        if (
          !item.last ||
          !['create', 'write', 'edit'].includes(item.kind) ||
          (item.kind === 'create'
            ? !!item.base
            : !item.base || item.base !== owned.get(item.path)?.last) ||
          (item.binary && !item.doc?.generated && !item.doc?.authored)
        ) {
          owned.delete(item.path);
          continue;
        }
        const group = item.kind === 'create' ? 'file:' + item.id : owned.get(item.path)!.group;
        owned.set(item.path, { last: item.last, group });
        const at = Date.parse(set.at);
        if (!(at >= Date.now() - KEEP_DAYS * 86400000)) continue;
        entries.push({
          group,
          at,
          file: item,
          meta: {
            id: versionId(chat, set.id, item.id, item.last),
            name: basename(item.path),
            file,
            line: set.message,
            set: set.id,
            item: item.id,
            media: mediaView(item),
            version: 0,
            current: false
          }
        });
      }
    }
  }
  const groups = new Map<string, Snapshot[]>();
  for (const x of entries.sort((a, b) => a.at - b.at)) {
    const group = groups.get(x.group) ?? [];
    x.meta.version = group.push(x);
    groups.set(x.group, group);
  }
  for (const group of groups.values()) {
    const last = group.at(-1)!;
    (group.find((x) => x.meta.id === last.selected) ?? last).meta.current = true;
  }
  return entries.reverse();
}

export async function creations(
  chat: string,
  anchor?: { line: string; index: number } | { item: string }
) {
  const entries = await snapshots(chat, !anchor ? 'all' : 'line' in anchor ? 'inline' : 'file');
  if (!anchor) return entries.map((x) => x.meta);
  const target = entries.find(({ meta }) =>
    'line' in anchor
      ? meta.line === anchor.line && meta.index === anchor.index
      : meta.item === anchor.item
  );
  if (!target) return [];
  return entries.filter((x) => x.group === target.group).map((x) => x.meta);
}

export async function creationPreview(chat: string, id: string) {
  const entry = (await snapshots(chat)).find((x) => x.meta.id === id);
  if (entry?.file && !entry.file.binary && /\.(md|txt|csv)$/.test(entry.meta.file)) {
    const bytes = readVersion(entry, await accessForWrites());
    return { source: bytes.toString('utf8'), file: entry.meta.file };
  }
  if (!entry?.source) stale();
  return { source: entry.source, file: entry.meta.file };
}
function readVersion(x: Snapshot, access: AccessChoice) {
  if (x.source) return Buffer.from(x.source);
  const item = x.file;
  if (!item?.last) stale();
  const path = checkWrite(item.path, access, writeRoots(access), true);
  if (!path.ok || path.path !== item.path || titlesOnlyAt(item.path, access)) error(403, denied);
  const bytes = image(item.last);
  if (!bytes || hashOf(bytes) !== item.last) stale();
  return bytes;
}

export async function createDraftProject(chat: string, name: string, versionId: string) {
  const x = (await snapshots(chat)).find((x) => x.meta.id === versionId);
  if (!x) stale();
  const access = await accessForWrites();
  return saveSeededProject(name, access, { name: x.meta.file, bytes: readVersion(x, access) });
}

export async function promoteCreation(chat: string, id: string, name: string, switchToAsk?: true) {
  const mem = await memory();
  if (await mem.getSetting(projectKey(chat)))
    error(409, 'This chat already has a project. Use a new chat to work in another project.');
  await checkNewProject(chat, switchToAsk);
  const created = await createDraftProject(chat, name, id);
  try {
    await linkSeededProject(chat, created.id, switchToAsk);
  } catch {
    error(
      409,
      'The new project is safe in Projects. Finish active work, then link it from this chat.'
    );
  }
  return created;
}

export async function saveCreation(chat: string, id: string, restore?: string) {
  if (Object.hasOwn(activeChats(), chat))
    error(409, 'Wait until this reply finishes and try again.');
  const entries = await snapshots(chat);
  const x = entries.find((x) => x.meta.id === id);
  if (!x) stale();
  const group = entries.filter((y) => x.group === y.group);
  const head = group[0];
  if (restore && group.find((y) => y.meta.current)?.meta.id !== restore) stale();
  if (restore && x.source) {
    // Only a pointer on the latest answer changes. Earlier answers are immutable.
    const { rows } = await (
      await memory()
    ).db.query(
      `update chat_messages set trail=jsonb_set(
       coalesce(trail,'{"steps":[],"summary":"","ms":0}'::jsonb),'{activeDrafts}',
       coalesce(trail->'activeDrafts','{}'::jsonb)||$3::jsonb)
     where chat_id=$1 and id=$2 and role='uuli' and not failed
      and (trail->'activeDrafts'->>$4::text) is not distinct from $5::text returning id`,
      [
        chat,
        head.meta.line,
        JSON.stringify({ [String(head.meta.index)]: id }),
        String(head.meta.index),
        head.selected ?? null
      ]
    );
    if (!rows.length) stale();
    return { name: x.meta.name };
  }
  const access = await accessForWrites();
  return writeCopy(
    chat,
    head.meta.line,
    access,
    readVersion(x, access),
    x.meta,
    x.file,
    restore ? head.file : undefined
  );
}

export function canCopyOutput(item: Item) {
  return (
    !!item.last &&
    /^[a-f0-9]{64}$/.test(item.last) &&
    item.state === 'applied' &&
    ['create', 'write', 'edit'].includes(item.kind) &&
    !!seedName(extname(item.path).toLowerCase().slice(1)) &&
    !secondLook(relative(item.root, item.path), null, null, false)
  );
}

// The caller resolves this exact item through resultItem immediately before the
// copy. Neither a path nor any bytes from the requesting page are accepted.
export async function saveOutputCopy(parent: string, line: string, item: Item) {
  const access = await accessForWrites();
  const path = check(item.path, access);
  if (
    !path.ok ||
    path.path !== item.path ||
    titlesOnlyAt(item.path, access) ||
    !canCopyOutput(item)
  )
    stale();
  const bytes = image(item.last!);
  const file = seedName(extname(item.path).toLowerCase().slice(1));
  if (!bytes || !file || hashOf(bytes) !== item.last) stale();
  // Only the visible file crosses into the parent. Keep the child's review
  // text, change steps, paths, annotations and approval state in its chat.
  const doc = item.doc
    ? { name: item.doc.name, bytes: bytes.length, source: '', generated: true as const }
    : undefined;
  return writeCopy(
    parent,
    line,
    access,
    bytes,
    { name: basename(item.path), file },
    { binary: item.binary, doc }
  );
}

async function writeCopy(
  chat: string,
  line: string,
  access: AccessChoice,
  bytes: Buffer,
  meta: Pick<Creation, 'file' | 'name'>,
  from?: Pick<Item, 'binary' | 'doc'>,
  restore?: Item
) {
  const dir = await draftDirectory();
  const ext = extname(meta.file);
  const base = projectSlug(basename(meta.name, ext).slice(0, 45)) || 'draft';
  const roots = writeRoots(access);
  const set = newSet(chat, 'ask');
  set.message = line;
  for (let n = 1; n <= 100; n++) {
    const path = restore ? restore.path : join(dir, base + (n === 1 ? '' : '-' + n) + ext);
    const target = checkWrite(path, access, roots, true, bytes.length);
    if (
      !target.ok ||
      target.path !== path ||
      target.root.kind !== 'everyday' ||
      secondLook(relative(target.root.path, path), null, null, false) ||
      titlesOnlyAt(path, access)
    )
      error(403, denied);
    if (!restore && target.exists) continue;
    if (restore && (!restore.last || !target.exists)) stale();
    const kind = restore ? 'edit' : 'create';
    const appliedFile = applyFile({
      chat,
      set: set.id,
      kind,
      path,
      text: bytes,
      expect: restore?.last ?? null
    });
    if (!appliedFile.ok) stale();
    applied(set, {
      kind,
      path,
      shown: shown(path, target.home),
      root: target.root.path,
      step: appliedFile.step,
      binary: from?.binary,
      doc: from?.doc
    });
    return { name: basename(path) };
  }
  error(409, 'Choose a different draft name.');
}
