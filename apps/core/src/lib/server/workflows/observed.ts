import { workers } from './active.ts';
import { memory } from '@uuli/memory';
import { sessionOf } from '../live/session.ts';
import { workflowChanges } from '../live/worktree.ts';
import { localPreviewUrl } from '../../chats/development.ts';
import { mergeChecks, receipt } from './receipt.ts';
export async function collectReceipt(
  id: string,
  session: ReturnType<typeof sessionOf>,
  result: ReturnType<typeof receipt>
) {
  result.checks = mergeChecks(workers.get(id)?.checks, result.checks);
  if (!session?.worktree) return;
  const mem = await memory();
  if (sessionOf(id)?.id === session.id) {
    const changes = await workflowChanges(session.worktree).catch(() => undefined);
    if (changes) {
      result.commits = changes.commits;
      result.changedFiles = changes.changedFiles;
    }
    const { previewRows } = await import('../live/dev-server.ts');
    const peers = await mem.db.query<{ child_chat_id: string }>(
      'select child_chat_id from workflow_tasks where run_id=$1',
      [workers.get(id)?.run.id ?? null]
    );
    const owners = new Set([id, ...peers.rows.map((row) => row.child_chat_id)]);
    const seen = new Set<string>();
    result.previewUrls = previewRows()
      .filter((p) => {
        const owner = sessionOf(p.chat);
        return (
          p.ready &&
          owners.has(p.chat) &&
          owner?.id === p.session &&
          owner?.worktree?.folder === session.folder
        );
      })
      .flatMap((p) => {
        const url = localPreviewUrl(p.port, p.launchUrl);
        if (!url || seen.has(url)) return [];
        seen.add(url);
        return [{ name: p.service || 'Preview', url }];
      });
    const { githubRepo } = await import('../live/pull-policy.ts');
    const links = await mem.getSetting<
      Record<string, import('../../chats/resources.ts').LinkedPull>
    >('linked-pulls:' + id);
    const pr = Object.values(links ?? {}).at(-1);
    if (pr && githubRepo('https://github.com/' + pr.repo) === pr.repo)
      result.pullRequest = {
        number: pr.number,
        url: 'https://github.com/' + pr.repo + '/pull/' + pr.number,
        state: pr.kind
      };
  }
}
