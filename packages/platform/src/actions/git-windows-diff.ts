import { formatPatch, structuredPatch } from 'diff';
import { join } from 'node:path';
import { contents, oidOK, requireSafe, safeName, type Store } from './git-windows-files.ts';
import { blob, filesAt } from './git-windows-tree.ts';

async function disk(repo: Store, path: string) {
  try {
    return await contents(join(repo.cwd, path));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw e;
  }
}

// A conflicted file still has working contents to review.
async function working(repo: Store) {
  const { files, unmerged } = await repo.staged();
  for (const [file, sides] of unmerged) {
    const side = sides[2] ?? sides[3] ?? sides[1];
    if (side) files.set(file, side);
  }
  return files;
}

// File lists can name every path in a large merge. Patches stay short.
const listLimit = 16 * 1024 * 1024;
export async function diff(repo: Store, args: string[], prefix?: number) {
  const split = args.indexOf('--');
  requireSafe(split > 0);
  const flags = args.slice(0, split);
  const refs = flags.filter(oidOK);
  requireSafe(refs.length === 1 || refs.length === 2);
  const paths = new Set(args.slice(split + 1).map(safeName));
  const before = await filesAt(repo, refs[0]);
  const snapshot = refs.length === 2;
  const listing = flags.includes('--numstat') || flags.includes('--name-only');
  const after = snapshot ? await filesAt(repo, refs[1]) : await working(repo);
  let result = '';
  const files = [...new Set([...before.keys(), ...after.keys()])].sort();
  for (const file of files) {
    if (paths.size && !paths.has(file)) continue;
    const first = before.get(file),
      last = after.get(file);
    if (snapshot && first?.oid === last?.oid && first?.mode === last?.mode) continue;
    if (flags.includes('--name-only') && snapshot) {
      result += file + '\0';
      continue;
    }
    const left = first ? await blob(repo, first.oid) : undefined;
    const right = !last
      ? undefined
      : snapshot
        ? await blob(repo, last.oid)
        : await disk(repo, file);
    if ((!left && !right) || (left && right && left.equals(right) && first?.mode === last?.mode))
      continue;
    const binary = [left, right].some(
      (data) => data && (data.includes(0) || data.length > 2 * 1024 * 1024)
    );
    const patch = binary
      ? undefined
      : structuredPatch(
          left ? 'a/' + file : '/dev/null',
          right ? 'b/' + file : '/dev/null',
          left?.toString() ?? '',
          right?.toString() ?? '',
          '',
          '',
          { timeout: 250, maxEditLength: 5000, context: 3 }
        );
    if (flags.includes('--numstat')) {
      const count = (prefix: string) =>
        patch?.hunks.reduce(
          (total, h) => total + h.lines.filter((line) => line.startsWith(prefix)).length,
          0
        ) ?? '-';
      result += count('+') + '\t' + count('-') + '\t' + file + '\0';
    } else {
      result += 'diff --git a/' + file + ' b/' + file + '\n';
      if (!left) result += 'new file mode ' + last?.mode + '\n';
      if (!right) result += 'deleted file mode ' + first?.mode + '\n';
      result += patch ? formatPatch(patch) : 'Binary file or large change omitted\n';
    }
    if (prefix !== undefined && result.length >= prefix) return result.slice(0, prefix);
    requireSafe(result.length <= (listing ? listLimit : 256 * 1024));
  }
  return result;
}
