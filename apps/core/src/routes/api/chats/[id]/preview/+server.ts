import { error, json } from '@sveltejs/kit';
import { memory } from '@uuli/memory';
import { z } from 'zod';
import { localPreviewUrl } from '#lib/chats/development.ts';
import { markedPrivate, type TitledChat } from '#lib/server/chat-privacy.ts';
import { logApproval } from '#lib/server/approval-history.ts';
import { appPreviewGrant } from '#lib/server/sign-in.ts';
import {
  previewLoginHeader,
  previewRows,
  previewToken,
  readyUrl,
  workerPreviewPort
} from '#lib/server/live/dev-server.ts';
import { ownsProjectPreview } from '#lib/server/live/preview-session.ts';
import { effectiveSession } from '#lib/server/live/mode.ts';
import { desktopBoxAvailable } from '#lib/server/live/desktop-box.ts';
import { macCommandsAvailable } from '#lib/server/live/mac-command.ts';
import { workflowResults } from '#lib/server/workflows/results.ts';

const id = z.string().min(1).max(160);
const body = z.strictObject({
  target: z.union([
    z.strictObject({ line: id, task: id, url: z.string().max(1024) }),
    z.strictObject({
      chat: id,
      session: id,
      token: id,
      port: z.int().min(1024).max(65535),
      path: z.string().max(512).optional()
    })
  ]),
  check: z.boolean()
});

// Only the current chat or a visible handoff in the same folder can surface a service.
async function related(parent: string, child: string) {
  if (child === parent) return true;
  const { db } = await memory();
  const { rows } = await db.query<TitledChat>(
    "select id,title,title_private,created_at from chats where archived_at is null and (id=$1 or (id=$2 and context='handoff:'||$1 and folder_id is not distinct from (select folder_id from chats where id=$1)))",
    [parent, child]
  );
  return rows.length === 2 && !(await markedPrivate(rows, db)).size;
}

// This route can never start a process. A URL from an answer is not authority
// to navigate a native view, even if it points to the loopback interface.
async function address(parent: string, { target, check }: z.infer<typeof body>) {
  if ('line' in target) {
    const results = await workflowResults(parent, target.line, !check);
    const copy = results.find((r) => r.task === target.task)?.copy;
    if (!copy?.preview || copy.preview !== target.url) return;
    return copy.preview;
  }
  const { chat, session, token, port, path } = target;
  if (!(macCommandsAvailable() || desktopBoxAvailable()) || !(await related(parent, chat))) return;
  const allowed = async () => {
    const owner = await effectiveSession(chat);
    return (
      ((await ownsProjectPreview(chat, session)) ||
        (owner?.worktree &&
          owner.id === session &&
          (owner.commandsFine || workerPreviewPort(session, port, token)))) &&
      previewToken(session, port) === token
    );
  };
  if (!(await allowed())) return;
  const row = previewRows().find(
    (p) =>
      p.ready && p.chat === chat && p.session === session && p.port === port && p.token === token
  );
  if (!row) return;
  const launch = localPreviewUrl(port, row.launchUrl);
  if (!launch || (!check && ((await readyUrl(session, port)) !== launch || !(await allowed()))))
    return;
  return path === undefined ? launch : localPreviewUrl(port, path);
}

export async function POST({ params, request }) {
  const data = body.safeParse(await request.json().catch(() => null));
  if (!data.success) error(400);
  const target = data.data.target;
  const token =
    'line' in target
      ? previewRows().find((r) => r.port === Number(URL.parse(target.url)?.port))?.token
      : target.token;
  const url = await address(params.id, data.data);
  if (!url) error(409);
  if (!data.data.check && !(await logApproval(params.id, 'open-preview', 'allowed'))) error(409);
  const ticket = data.data.check
    ? undefined
    : appPreviewGrant(params.id, url, token ? previewLoginHeader(url, token) : undefined);
  return json({ url, ticket }, { headers: { 'cache-control': 'private, no-store' } });
}
