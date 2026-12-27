import { createHash } from 'node:crypto';
import type {
  DiffDetail,
  DiffFile,
  DiffPage,
  DiffScope,
  ReviewLine
} from '../../chats/diff-types.ts';
import { visibleName, requireState } from '../live/checkpoint-space.ts';
import type { SSHHost } from './types.ts';
import { remoteCommand } from './ssh-transport.ts';

type Query = {
  scope: DiffScope;
  path?: string;
  member?: string;
  revision?: string;
  focus?: string;
  offset?: number;
};
const hash = (...args: string[]) => createHash('sha256').update(JSON.stringify(args)).digest('hex');
export function patchLines(body: string): DiffDetail {
  const lines: ReviewLine[] = [];
  let old = 0,
    next = 0,
    hunk = false;
  for (const l of body.split('\n')) {
    const hit = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(l);
    if (hit) {
      if (hunk) lines.push({ op: '…', old: null, new: null, text: '…' });
      old = Number(hit[1]);
      next = Number(hit[2]);
      hunk = true;
      continue;
    }
    const op = l[0];
    if (!hunk || (op !== '+' && op !== '-' && op !== ' ')) continue;
    if (lines.length >= 4000 || l.length > 16000) return { binary: false, lines, truncated: true };
    lines.push({
      op,
      text: l.slice(1),
      old: op === '+' ? null : old++,
      new: op === '-' ? null : next++
    });
  }
  return { lines, binary: !hunk && /^Binary files /m.test(body), truncated: false };
}
// Use Git's NUL-separated names, never parse a displayed path from a patch header.
export function remoteRows(status: string, diff: string, stamp: string) {
  const files = new Map<string, { file: DiffFile; body: string }>();
  const edits = new Map(
    status
      .split('\0')
      .filter(Boolean)
      .map((s) => [s.slice(3), s.slice(0, 2)])
  );
  const split = diff.indexOf('\0\0');
  requireState(!diff || split > 0);
  const headers = diff ? diff.slice(0, split).split('\0') : [];
  const patches = diff
    ? diff
        .slice(split + 2)
        .split(/^diff --git /m)
        .slice(1)
    : [];
  requireState(headers.length === patches.length * 2);
  for (const [i, body] of patches.entries()) {
    const path = headers[i * 2 + 1],
      header = headers[i * 2];
    if (!visibleName(path) || !/^:(?:100[67]\d\d|000000) (?:100[67]\d\d|000000) /.test(header))
      continue;
    const status = header.at(-1);
    const marks = edits.get(path) ?? '  ';
    const { binary } = patchLines(body);
    const file: DiffFile = {
      path,
      status: status === 'A' || status === 'D' ? status : 'M',
      staged: marks[0] !== ' ',
      unstaged: marks[1] !== ' ',
      binary,
      added: (body.match(/^\+/gm)?.length ?? 0) - (body.includes('\n+++ ') ? 1 : 0),
      removed: (body.match(/^-/gm)?.length ?? 0) - (body.includes('\n--- ') ? 1 : 0),
      revision: hash(stamp, path, body)
    };
    files.set(path, { file, body });
  }
  for (const [path, marks] of edits) {
    if (marks !== '??' || !visibleName(path) || files.has(path)) continue;
    files.set(path, {
      file: {
        path,
        status: 'U',
        staged: false,
        unstaged: true,
        binary: false,
        added: 0,
        removed: 0,
        revision: hash(stamp, path)
      },
      body: ''
    });
  }
  return files;
}
export async function remoteDiff(
  chat: string,
  host: SSHHost,
  q: Query
): Promise<DiffPage | DiffDetail> {
  requireState(
    !q.member && q.scope !== 'turn',
    'Remote projects support the working tree and branch.'
  );
  const git = async (args: string[], acceptOne = false) => {
    const r = await remoteCommand(chat, host, [
      'git',
      '--no-optional-locks',
      '--no-pager',
      '--literal-pathspecs',
      '-c',
      'core.fsmonitor=false',
      '-c',
      'core.hooksPath=/dev/null',
      ...args
    ]);
    requireState(
      r.code === 0 || (acceptOne && r.code === 1),
      'Couldn’t read the remote checkout. Check the connection and branch.'
    );
    return r.stdout;
  };
  requireState(
    !(await git(['rev-parse', '--show-prefix'])).trim(),
    'Choose the root of the remote repository.'
  );
  let base: string | null = null,
    ref = 'HEAD';
  if (q.scope === 'branch') {
    for (const candidate of ['refs/remotes/origin/HEAD', 'refs/heads/main', 'refs/heads/master']) {
      const oid = (await git(['merge-base', 'HEAD', candidate]).catch(() => '')).trim();
      if (/^[a-f0-9]{40,64}$/.test(oid)) {
        ref = oid;
        base = candidate.replace(/^refs\/(?:remotes|heads)\//, '');
        break;
      }
    }
    requireState(base, 'No remote base branch was found.');
  }
  const flag = [
    '--no-ext-diff',
    '--no-textconv',
    '--no-color',
    '--no-renames',
    '--ignore-submodules=all'
  ];
  const [status, diff] = await Promise.all([
    git([
      'status',
      '--porcelain=v1',
      '-z',
      '--no-renames',
      '--untracked-files=all',
      '--ignore-submodules=all'
    ]),
    git(['diff', ...flag, '--patch', '--raw', '-z', ref, '--'])
  ]);
  const rows = remoteRows(status, diff, hash(chat, host.fingerprint, host.folder, ref));
  if (q.path) {
    const r = rows.get(q.path);
    requireState(r && (!q.revision || q.revision === r.file.revision));
    if (r.file.status === 'U') {
      const body = await git(
        ['diff', '--no-index', ...flag, '--', '/dev/null', './' + q.path],
        true
      );
      requireState(/^new file mode 100[67]\d\d$/m.test(body));
      return patchLines(body);
    }
    return patchLines(r.body);
  }
  const all = Array.from(rows.values(), (r) => r.file);
  const i = all.findIndex((f) => f.path === q.focus);
  if (i > 0) all.unshift(...all.splice(i, 1));
  const start = q.offset ?? 0;
  return {
    remote: host.alias,
    git: true,
    turns: [],
    base,
    files: all.slice(start, start + 100),
    total: all.length,
    added: all.reduce((n, f) => n + f.added, 0),
    removed: all.reduce((n, f) => n + f.removed, 0)
  };
}
