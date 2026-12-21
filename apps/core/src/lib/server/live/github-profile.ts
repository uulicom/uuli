import { AsyncLocalStorage } from 'node:async_hooks';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { memory } from '@uuli/memory';

export const githubKey = (folder: string) => 'github-login:' + folder;
export const validLogin = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-z\d][a-z\d-]{0,38}$/i.test(value);
const directories = new AsyncLocalStorage<string>();
export function githubEnv(): NodeJS.ProcessEnv {
  const directory = directories.getStore();
  return directory ? { GH_CONFIG_DIR: directory } : {};
}

export async function githubLogin(chat: string) {
  const mem = await memory();
  const { rows } = await mem.db.query<{ folder_id: string | null }>(
    'select folder_id from chats where id=$1 and archived_at is null',
    [chat]
  );
  if (!rows.length) throw new Error('Chat unavailable');
  const folder = rows[0].folder_id;
  return folder ? ((await mem.getSetting<string>(githubKey(folder))) ?? '') : '';
}

// gh resolves the selected name in the user's own Keychain. The CLI may
// silently use its active account for an unknown name, so check the identity.
export async function withGithubLogin<T>(
  login: string,
  identify: () => Promise<{ login: string }>,
  work: () => Promise<T>
) {
  if (login === '') return work();
  const profile = await openGithubLogin(login, identify);
  try {
    return await directories.run(profile.dir, work);
  } finally {
    await profile.close();
  }
}

// Never fall through to the Mac's active account when the pinned account is unavailable.
export async function emptyGithubLogin() {
  const dir = await mkdtemp(join(tmpdir(), 'uuli-gh-empty-'));
  return { dir, close: () => rm(dir, { recursive: true, force: true }) };
}

// A native provider needs the same directory for the lifetime of its turn.
export async function openGithubLogin(login: string, identify: () => Promise<{ login: string }>) {
  if (!validLogin(login)) throw new Error('Invalid GitHub CLI login');
  const dir = await mkdtemp(join(tmpdir(), 'uuli-gh-'));
  const close = () => rm(dir, { recursive: true, force: true });
  try {
    await writeFile(
      join(dir, 'hosts.yml'),
      'github.com:\n    user: "' +
        login +
        '"\n    users:\n        "' +
        login +
        '":\n    git_protocol: https\n',
      { mode: 0o600, flag: 'wx' }
    );

    const user = await directories.run(dir, identify);
    if (user.login !== login) throw new Error('Check GitHub CLI in Folder settings');
    return { dir, close };
  } catch (error) {
    await close();
    throw error;
  }
}
