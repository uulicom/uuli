// Evidence kept for a capability rerun. Apply codes, file diffs, URLs and note contents stay out
// of the card summaries. The per-state synthetic database remains available for a closer look.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync, readlinkSync } from 'node:fs';
import { join } from 'node:path';
import type { ChatMessage } from '../../apps/core/src/lib/server/chats.ts';
import type { setView } from '../../apps/core/src/lib/server/live/changes.ts';
import type { ChatDraft } from '../../apps/core/src/lib/draft-cards.ts';

type AuditMessage = Pick<ChatMessage, 'id' | 'role' | 'noted' | 'rules' | 'trail'> & {
  sets?: ReturnType<typeof setView>[];
};

export function cardReceipts(messages: AuditMessage[], answer: AuditMessage) {
  const trail = answer.trail as AuditMessage['trail'] & { drafts?: ChatDraft[] };
  return {
    answerId: answer.id,
    sets: (answer.sets ?? []).map((set) => ({
      id: set.id,
      mode: set.mode,
      folderApprovals: set.asks.length,
      items: set.items.map((item) => ({
        id: item.id,
        kind: item.kind,
        state: item.state,
        needsFolder: !!item.folder,
        ...(item.doc ? { bytes: item.doc.bytes, pages: item.doc.pages } : {})
      }))
    })),
    notes: messages.flatMap((line) =>
      (line.noted ?? []).map((note) => ({
        message: line.id,
        fresh: note.fresh,
        tool: note.tool,
        waiting: !!note.waiting,
        calendar: !!note.calendar,
        page: !!note.page
      }))
    ),
    ruleCards: (answer.rules ?? []).length,
    drafts: (trail?.drafts ?? []).map((draft) => ({ n: draft.n, as: draft.as })),
    readAsks: (trail?.readAsks ?? []).map((ask) => ({ kind: ask.kind, answer: ask.answer }))
  };
}

function git(root: string, args: string[]) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trimEnd();
}

// Hash relative names, file types, executable bits and contents in a stable order, including
// deletions. Lengths and boundaries are unambiguous because each entry is encoded as JSON.
function treeDigest(root: string, paths: string[], base = '') {
  const hash = createHash('sha256').update(base);
  for (const path of [...new Set(paths)].sort()) {
    const file = join(root, path);
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (!stat) hash.update(JSON.stringify([path, 'missing']));
    else if (stat.isSymbolicLink()) hash.update(JSON.stringify([path, 'link', readlinkSync(file)]));
    else if (stat.isFile()) {
      const bytes = createHash('sha256').update(readFileSync(file)).digest('hex');
      hash.update(JSON.stringify([path, 'file', !!(stat.mode & 0o111), bytes]));
    } else throw new Error('Unexpected entry in audit fingerprint: ' + path);
  }
  return hash.digest('hex');
}

export function runProvenance(root: string, build: string) {
  const revision = git(root, ['rev-parse', 'HEAD']);
  const changed = [
    ...git(root, ['diff', '--no-renames', '--name-only', '-z', 'HEAD']).split('\0'),
    ...git(root, ['ls-files', '--others', '--exclude-standard', '-z']).split('\0')
  ].filter(Boolean);
  const paths = readdirSync(build, { recursive: true, encoding: 'utf8' }).filter(
    (path) => !lstatSync(join(build, path)).isDirectory()
  );
  return {
    revision,
    modified: changed.length > 0,
    sourceSha256: treeDigest(root, changed, revision),
    buildSha256: treeDigest(build, paths)
  };
}
