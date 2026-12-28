import { isUtf8 } from 'node:buffer';
import type { DiffDetail, DiffFile } from '../../chats/diff-types.ts';
import { counts, reviewLines } from './diff.ts';
import { hashOf } from './journal.ts';
import {
  loadBytes,
  requireState,
  type Entry,
  type Entries,
  type Shot,
  type Space
} from './checkpoint-space.ts';

const maxText = 2 * 1024 * 1024;
const maxLines = 50_000;
export const sameEntry = (a?: Entry, b?: Entry) => a?.oid === b?.oid && a?.mode === b?.mode;
export function changedFiles(before: Shot, after: Shot, index?: Entries) {
  const names = new Set([
    ...before.entries.keys(),
    ...after.entries.keys(),
    ...(index?.keys() ?? [])
  ]);
  return [...names]
    .filter((file) => {
      const a = before.entries.get(file),
        b = after.entries.get(file);
      return !sameEntry(a, b) || (index && !sameEntry(a, index.get(file)));
    })
    .sort();
}
function textOf(bytes: Buffer | null) {
  if (!bytes) return null;
  if (bytes.includes(0) || !isUtf8(bytes)) return;
  if (bytes.length > maxText) return false;
  const text = bytes.toString();
  return text.split(/\r\n?|\n/, maxLines + 1).length > maxLines ? false : text;
}
function image(data: Buffer | null) {
  if (!data || data.length > 4 * 1024 * 1024) return;
  const kind =
    data.subarray(0, 8).toString('hex') === '89504e470d0a1a0a'
      ? 'png'
      : data.subarray(0, 3).toString('hex') === 'ffd8ff'
        ? 'jpeg'
        : /^GIF8[79]a/.test(data.subarray(0, 6).toString())
          ? 'gif'
          : data.subarray(0, 4).toString() === 'RIFF' && data.subarray(8, 12).toString() === 'WEBP'
            ? 'webp'
            : null;
  if (kind) return 'data:image/' + kind + ';base64,' + data.toString('base64');
}
export type ImagePreview = (data: Buffer | null) => Promise<string | undefined>;

export async function inspectFile(
  space: Space,
  path: string,
  before: Shot,
  after: Shot,
  index?: Entries,
  detail = false,
  preview?: ImagePreview
) {
  const a = before.entries.get(path),
    b = after.entries.get(path),
    staged = index?.get(path);
  const [oldBytes, newBytes] = await Promise.all([
    loadBytes(space, before, path),
    loadBytes(space, after, path)
  ]);
  const old = textOf(oldBytes),
    next = textOf(newBytes);
  const binary = old === undefined || next === undefined;
  const file: DiffFile = {
    path,
    status: !a ? (index && !staged ? 'U' : 'A') : !b ? 'D' : 'M',
    revision: hashOf(JSON.stringify([space.chat, space.stamp, path, a, staged, b])),
    staged: !!index && !sameEntry(a, staged),
    unstaged: !!index && !sameEntry(b, staged),
    binary,
    ...(old === false || next === false ? { truncated: true } : {}),
    added: 0,
    removed: 0
  };
  let view: DiffDetail = { lines: [], binary, truncated: old === false || next === false };
  if (old !== undefined && old !== false && next !== undefined && next !== false) {
    if (detail) view = { ...view, ...reviewLines(old, next) };
    else Object.assign(file, counts(old, next));
  }
  if (detail && preview && (binary || /\.svg$/i.test(path))) {
    view.beforeImage = await preview(oldBytes);
    view.afterImage = await preview(newBytes);
  } else if (detail && binary) {
    view.beforeImage = image(oldBytes);
    view.afterImage = image(newBytes);
  }
  return { file, view };
}
export async function describe(
  space: Space,
  before: Shot,
  after: Shot,
  index?: Entries,
  path?: string
) {
  const files: DiffFile[] = [];
  for (const file of changedFiles(before, after, index)) {
    if ((path && file !== path) || !space.allowed(file)) continue;
    files.push((await inspectFile(space, file, before, after, index)).file);
  }
  requireState(space.current());
  return {
    files,
    total: files.length,
    added: files.reduce((n, f) => n + f.added, 0),
    removed: files.reduce((n, f) => n + f.removed, 0)
  };
}
