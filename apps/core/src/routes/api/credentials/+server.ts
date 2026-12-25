import { worktreeDesktop } from '#lib/server/homes.ts';
import { githubKey, validLogin, withGithubLogin } from '#lib/server/live/github-profile.ts';
import { githubLedger } from '#lib/server/live/pull-watch.ts';
import { logins, signedInUser } from '#lib/server/live/github.ts';
import { error, json } from '@sveltejs/kit';
import { macCommandsAvailable } from '#lib/server/live/mac-command.ts';
import {
  saveCliVariables,
  changeCliAction,
  credentials,
  removeCredential,
  saveBinding
} from '#lib/server/credentials.ts';
import { listFolders } from '#lib/server/chat-folders.ts';
import { services } from '#lib/credentials.ts';

import { memory } from '@uuli/memory';
import { shownChats, type TitledChat } from '#lib/server/chat-privacy.ts';
export async function GET({ url }: { url: URL }) {
  if (!macCommandsAvailable() && !worktreeDesktop()) error(404);
  return json(
    {
      rows: await credentials(),
      folders: await listFolders(),
      ...(url.searchParams.has('folder')
        ? {
            githubLogin:
              (await (
                await memory()
              ).getSetting<string>(githubKey(url.searchParams.get('folder')!))) ?? '',
            chats: await shownChats(
              (
                await (
                  await memory()
                ).db.query<TitledChat>(
                  'select id,title,created_at,title_private from chats where folder_id=$1 and archived_at is null order by updated_at desc',
                  [url.searchParams.get('folder')]
                )
              ).rows
            )
          }
        : {})
    },
    { headers: { 'cache-control': 'no-store' } }
  );
}
export async function POST({ request }) {
  if (!macCommandsAvailable() && !worktreeDesktop()) error(404);
  if (!request.headers.get('content-type')?.startsWith('application/json')) error(400);
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== 'object') error(400);
  try {
    if (
      !macCommandsAvailable() &&
      (body.github ||
        body.cliVariables ||
        body.cliAction ||
        (body.remove !== true && body.service !== 'api'))
    )
      error(400);
    if (body.github === 'list' || body.github === 'select') {
      const { folder, login } = body;
      if (typeof folder !== 'string' || !(await listFolders()).some((f) => f.id === folder))
        error(400);
      if (body.github === 'list')
        return json(
          { ok: true, accounts: await githubLedger(0, logins) },
          { headers: { 'cache-control': 'no-store' } }
        );
      if (login !== '') {
        if (!validLogin(login)) error(400);
        await githubLedger(0, async () => {
          if (!(await logins()).some((row) => row.login === login))
            throw new Error('Unavailable login');
          await withGithubLogin(login, signedInUser, async () => true);
        });
      }
      await (await memory()).setSetting(githubKey(folder), login);
      return json({ ok: true });
    }
    if (body.cliVariables) {
      const input = body.cliVariables;
      const identity = body.developerIdentity;
      let savedId: string | undefined;
      const ok = await saveCliVariables(input, undefined, (id) => {
        savedId = id;
      });
      if (!ok || !savedId || input.chat || typeof identity !== 'string') return json({ ok });
      const { rememberDeveloperCli } = await import('#lib/server/folder-defaults.ts');
      const { logApproval } = await import('#lib/server/approval-history.ts');
      const row = (await credentials()).find((r) => r.id === savedId);
      if (!row || !(await logApproval(null, 'native-cli', 'allowed', 'folder')))
        return json({ ok });
      const connections = await rememberDeveloperCli(input.folder, identity, input.executable, row);
      return json({ ok, connections });
    }
    if (
      body.cliAction === true &&
      typeof body.id === 'string' &&
      typeof body.folder === 'string' &&
      typeof body.project === 'string'
    )
      return json({
        ok: await changeCliAction(body.id, body.folder, body.project, body.action, body.revoke)
      });
    if (body.remove === true && typeof body.id === 'string')
      return json({ ok: await removeCredential(body.id) });
    if (typeof body.service === 'string' && Object.hasOwn(services, body.service) && body.choice) {
      const saved = await saveBinding(body.service, body.choice, undefined, undefined, body.target);
      return json({ ok: !!saved });
    }
  } catch {
    return json({ ok: false });
  }
  error(400);
}
