import { createHash } from 'node:crypto';
import { stripVTControlCharacters } from 'node:util';
import { z } from 'zod';
import { forge } from './forges/index.ts';
import { allowed, load, githubCall, type Job } from './pull-watch.ts';
import { failedChecks, matchesReview } from './pull-policy.ts';
import { effectiveSession } from './mode.ts';
import { linked, previewHead } from './worktree.ts';
import { origin } from './github.ts';
import { requireMatch } from './forges/types.ts';
import { openMatcher } from '../gate/match.ts';
import { fenceable } from '../their-words.ts';
import type { ReviewExcerpt } from '../../chats/pull-status.ts';
import { reviewNumber } from '../../chats/forge.ts';

const request = z.strictObject({
  number: z.number().int().positive(),
  sha: z.string().regex(/^[a-f0-9]{40}$/),
  kind: z.enum(['checks', 'comments'])
});
const selection = request.extend({
  ids: z
    .array(z.string().regex(/^[a-f0-9]{64}$/))
    .min(1)
    .max(8)
});
export function excerpt(id: string, title: string, text: string): ReviewExcerpt {
  const body = fenceable(stripVTControlCharacters(text).slice(-4000), 4000, true);
  const label = fenceable(title, 150);
  return {
    id: createHash('sha256')
      .update(JSON.stringify([id, label, body]))
      .digest('hex'),
    title: label,
    body
  };
}
export function pickedFeedback(rows: ReviewExcerpt[], ids: string[]) {
  const selected = rows.filter((r) => ids.includes(r.id));
  requireMatch(selected.length === ids.length && new Set(ids).size === ids.length);
  const body = selected.map((r) => r.title + '\n' + r.body).join('\n\n');
  requireMatch(body.length > 0 && body.length <= 12000);
  return body;
}
export async function reviewFeedback(chat: string, data: unknown) {
  const r = request.parse(data);
  const job = await load(chat);
  requireMatch(
    job &&
      job.number === r.number &&
      job.sha === r.sha &&
      ['failed', 'created', 'waiting', 'review', 'green'].includes(job.state)
  );
  const s = await effectiveSession(chat);
  const tree = s?.worktree;
  requireMatch(s && tree && tree.branch === job.branch && s.commandsFine);
  // Bind selections to the work session and review, even for identical excerpts.
  const key = (j: Job, id = '') =>
    JSON.stringify([
      chat,
      s.id,
      j.repo,
      j.number,
      j.branch,
      j.base,
      j.sha,
      j.account,
      j.profile,
      id
    ]);
  const matches = async () => {
    const active = await effectiveSession(chat);
    return (
      active?.id === s.id &&
      active.commandsFine &&
      active.worktree?.folder === tree.folder &&
      active.worktree.branch === job.branch &&
      linked(tree) &&
      (await previewHead(tree)) === job.sha &&
      (await origin(tree.folder, true)) === job.repo &&
      (await allowed(chat, job))
    );
  };
  requireMatch(await matches());
  const adapter = forge(job.repo);
  const rows = await githubCall(
    chat,
    Buffer.byteLength(job.repo + job.sha),
    async () => {
      requireMatch((await adapter.authStatus()) === job.account);
      const view = await adapter.getChecks(job);
      requireMatch(matchesReview(job, view) && view.state === 'OPEN');
      if (r.kind === 'checks') {
        requireMatch(failedChecks(view) > 0);
        return [excerpt(key(job, 'check'), 'Failed check log', await adapter.failureLog(job))];
      }
      return (await adapter.listReviewThreads(job))
        .slice(0, 100)
        .map((t) => excerpt(key(job, t.id), t.path, t.body));
    },
    job.repo
  );
  const matcher = await openMatcher();
  const verdicts = await matcher.judge(rows.map((r) => ({ text: r.title + '\n' + r.body })));
  const current = await load(chat);
  requireMatch(
    current && key(current) === key(job) && current.state === job.state && (await matches())
  );
  return {
    session: s.id,
    rows: rows.filter((r, i) => !!r.body && verdicts[i] === null),
    number: reviewNumber(job.repo, job.number)
  };
}
export async function selectedFeedback(chat: string, data: unknown) {
  const { ids, ...request } = selection.parse(data);
  const { session, rows, number } = await reviewFeedback(chat, request);
  return {
    session,
    body: pickedFeedback(rows, ids),
    text:
      (request.kind === 'checks'
        ? 'Fix the failing checks on '
        : 'Address the selected review comments on ') +
      number +
      '. Work in this worktree, run relevant tests and report the results. Do not push or merge.'
  };
}
